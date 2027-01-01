/**
 * Editor object model, shared by the editor UI (rendering) and the export
 * engine. Coordinates are in display space, y-down, origin at the top-left
 * corner of the displayed page, in PDF points. This module must not import
 * pdf-lib so the UI can use it without pulling the PDF writer into the page
 * bundle.
 */
import type { LetterPicture } from '../stampText';
import type { AddedText, PageChanges, PictureFile } from '../text/model';
import type { FontFamily } from '../winAnsi';

interface BaseObject {
  id: string;
  page: number;
  opacity: number;
}

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextObject extends BaseObject, AddedText {
  type: 'text';
  /** Top left corner. */
  x: number;
  y: number;
}

export interface DrawObject extends BaseObject {
  type: 'draw';
  /** Flat list of x,y pairs. */
  points: number[];
  color: string;
  width: number;
}

export interface ShapeObject extends BaseObject, Area {
  type: 'rect' | 'ellipse';
  stroke: string | null;
  strokeWidth: number;
  fill: string | null;
}

export interface LineObject extends BaseObject {
  type: 'line' | 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  width: number;
}

export interface HighlightObject extends BaseObject {
  type: 'highlight';
  /** A line below or through the text instead of colour behind it. */
  line?: 'underline' | 'strike';
  /** One for each line of text. */
  areas: Area[];
  color: string;
}

/** Covers a part of the page. What is below it stays in the file. */
export interface WhiteoutObject extends BaseObject, Area {
  type: 'whiteout';
  color: string;
}

export interface MarkObject extends BaseObject, Area {
  type: 'mark';
  mark: 'check' | 'cross' | 'dot';
  color: string;
}

export interface LinkObject extends BaseObject, Area {
  type: 'link';
  url: string;
}

export interface ImageObject extends BaseObject, Area {
  type: 'image';
  assetId: string;
  /** What is written in it, if it is a picture of words. */
  lettering?: Lettering;
}

/** Words that the browser has drawn because no font in the document or in the extension has their letters. */
export interface Lettering extends Pick<LetterPicture, 'left' | 'height' | 'depth'> {
  text: string;
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  color: string;
  /** How long its lines can be, in ems. */
  room: number;
}

export interface SignatureObject extends BaseObject, Area {
  type: 'signature';
  /** Strokes as flat [u,v,…] lists normalised to the 0–1 box. */
  strokes: number[][];
  color: string;
  /** Stroke width as a fraction of the box height. */
  strokeRatio: number;
}

export type EditorObject = TextObject | DrawObject | ShapeObject | LineObject | HighlightObject | WhiteoutObject | MarkObject | LinkObject | ImageObject | SignatureObject;

export interface EditorAsset extends PictureFile {
  width: number;
  height: number;
}

/** Everything that was done to a document in the editor. */
export interface DocumentEdits {
  /** What was added, from back to front. */
  objects: EditorObject[];
  /** Picture files: those of added pictures and those that replace pictures of the document. */
  assets: Record<string, EditorAsset>;
  /** What changed of what was already there, by page. */
  pages?: Record<number, PageChanges>;
  /** What the editing session found out about the document's fonts, see EditSession.usedCodes. */
  usedCodes?: Record<string, number[]>;
  /** Fields and notes become part of their pages, so that nobody can change them any more. */
  isFinal?: boolean;
}

/** Smooth SVG path through points using quadratic curves between midpoints. */
export function pointsToSvgPath(points: number[]): string {
  const n = Math.floor(points.length / 2);
  if (n === 0) return '';
  const f = (v: number) => Math.round(v * 100) / 100;
  const x = (i: number) => points[i * 2]!;
  const y = (i: number) => points[i * 2 + 1]!;
  if (n === 1) return `M ${f(x(0))} ${f(y(0))} L ${f(x(0) + 0.01)} ${f(y(0))}`;
  if (n === 2) return `M ${f(x(0))} ${f(y(0))} L ${f(x(1))} ${f(y(1))}`;
  let d = `M ${f(x(0))} ${f(y(0))}`;
  for (let i = 1; i < n - 1; i++) {
    const mx = (x(i) + x(i + 1)) / 2;
    const my = (y(i) + y(i + 1)) / 2;
    d += ` Q ${f(x(i))} ${f(y(i))} ${f(mx)} ${f(my)}`;
  }
  d += ` L ${f(x(n - 1))} ${f(y(n - 1))}`;
  return d;
}

export function signatureToPoints(obj: Pick<SignatureObject, 'x' | 'y' | 'w' | 'h'>, stroke: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < stroke.length; i += 2) out.push(obj.x + stroke[i]! * obj.w, obj.y + stroke[i + 1]! * obj.h);
  return out;
}

/** Arrow head triangle (y-down coordinates) as an SVG path. */
export function arrowHeadPath(obj: Pick<LineObject, 'x1' | 'y1' | 'x2' | 'y2' | 'width'>): string {
  const len = Math.max(8, obj.width * 4);
  const angle = Math.atan2(obj.y2 - obj.y1, obj.x2 - obj.x1);
  const spread = Math.PI / 7;
  const p1 = [obj.x2 - len * Math.cos(angle - spread), obj.y2 - len * Math.sin(angle - spread)];
  const p2 = [obj.x2 - len * Math.cos(angle + spread), obj.y2 - len * Math.sin(angle + spread)];
  return `M ${obj.x2} ${obj.y2} L ${p1[0]} ${p1[1]} L ${p2[0]} ${p2[1]} Z`;
}

/** End point of the arrow's shaft, so the line does not poke through the head. */
export function arrowShaftEnd(obj: Pick<LineObject, 'x1' | 'y1' | 'x2' | 'y2' | 'width'>): [number, number] {
  const len = Math.max(8, obj.width * 4) * 0.8;
  const angle = Math.atan2(obj.y2 - obj.y1, obj.x2 - obj.x1);
  const total = Math.hypot(obj.x2 - obj.x1, obj.y2 - obj.y1);
  if (total <= len) return [obj.x1, obj.y1];
  return [obj.x2 - len * Math.cos(angle), obj.y2 - len * Math.sin(angle)];
}

/** What is drawn in an area of text: colour over all of it, or a line. */
export function markupBox({ line }: Pick<HighlightObject, 'line'>, { x, y, w, h }: Area): Area {
  if (!line) return { x, y, w, h };
  const thickness = Math.max(0.6, 0.06 * h);
  return { x, y: y + (line === 'underline' ? 0.92 : 0.56) * h - thickness / 2, w, h: thickness };
}

/** Outline of a mark as an SVG path: `width` is that of the stroke, none for marks that are filled. */
export function markPath({ mark, x, y, w, h }: Pick<MarkObject, 'mark' | keyof Area>): { path: string; width?: number } {
  const at = (u: number, v: number): string => `${x + u * w} ${y + v * h}`;
  const width = 0.12 * Math.min(w, h);
  if (mark === 'check') return { path: `M ${at(0.08, 0.55)} L ${at(0.38, 0.85)} L ${at(0.92, 0.15)}`, width };
  if (mark === 'cross') return { path: `M ${at(0.14, 0.14)} L ${at(0.86, 0.86)} M ${at(0.86, 0.14)} L ${at(0.14, 0.86)}`, width };
  return { path: `M ${at(0.16, 0.5)} A ${0.34 * w} ${0.34 * h} 0 1 0 ${at(0.84, 0.5)} A ${0.34 * w} ${0.34 * h} 0 1 0 ${at(0.16, 0.5)} Z` };
}

/** Chrome takes almost anything for the name of a server, even words with spaces between them. */
const hasServer = ({ hostname }: URL): boolean => /^(\[[\da-f:.]+\]|[\w-]+(\.[\w-]+)*\.?)$/i.test(hostname);

/** The kinds of addresses that links can open, and whether one of them is complete. */
const OPENABLE: Readonly<Record<string, (url: URL) => boolean>> = {
  'http:': hasServer,
  'https:': hasServer,
  'mailto:': ({ pathname, search }) => pathname.includes('@') || search !== '',
  'tel:': ({ pathname }) => /\d/.test(pathname),
};

/** The address a link opens, completed the way someone would mean it. None if it is not one that can be opened safely. */
export function linkTarget(input: string): string | undefined {
  const text = input.trim();
  if (!text) return undefined;
  // What stands before a port is not the kind of an address.
  const hasKind = /^[a-z][a-z\d+-]*:/i.test(text) && !/^localhost:\d/i.test(text);
  const complete = hasKind ? text : /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text) ? `mailto:${text}` : `https://${text}`;
  try {
    const url = new URL(complete);
    return OPENABLE[url.protocol]?.(url) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
