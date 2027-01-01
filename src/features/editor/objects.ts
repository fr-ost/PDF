/** What can be added to a page: how new objects look, and how they are moved and resized. */
import type { Area, EditorObject, TextObject } from '../../pdf/engines/annotations';

export type Handle = 'nw' | 'ne' | 'se' | 'sw' | 'p1' | 'p2';
export type SizeOfText = (text: TextObject) => { width: number; height: number };

/** How new objects look: like the last one of their kind. */
export interface Defaults {
  /** What was chosen for new text. Everything else is taken from the text around it. */
  text: { font?: string; size?: number; color?: string };
  draw: { color: string; width: number; opacity: number };
  shape: { stroke: string | null; fill: string | null; strokeWidth: number; opacity: number };
  line: { color: string; width: number; opacity: number };
  highlight: { color: string; opacity: number };
  underline: { color: string; opacity: number };
  strike: { color: string; opacity: number };
  mark: { color: string; opacity: number };
}

export const DEFAULTS: Defaults = {
  text: {},
  draw: { color: '#2563eb', width: 2.5, opacity: 1 },
  shape: { stroke: '#dc2626', fill: null, strokeWidth: 2, opacity: 1 },
  line: { color: '#111827', width: 2, opacity: 1 },
  highlight: { color: '#fde047', opacity: 0.45 },
  underline: { color: '#2563eb', opacity: 1 },
  strike: { color: '#dc2626', opacity: 1 },
  mark: { color: '#111827', opacity: 1 },
};

/** The defaults that an object follows. */
export function kindOf(object: EditorObject): Exclude<keyof Defaults, 'text'> | undefined {
  switch (object.type) {
    case 'rect':
    case 'ellipse':
      return 'shape';
    case 'line':
    case 'arrow':
      return 'line';
    case 'highlight':
      return object.line ?? 'highlight';
    case 'draw':
    case 'mark':
      return object.type;
    default:
      return undefined;
  }
}

/** Smallest size when resizing, in points. */
const SMALLEST = 4;
/** What stays visible of an object that is dragged over the edge of the page. */
const WITHIN_REACH = 10;

export const newId = (): string => crypto.randomUUID();

export function areaAround(xs: readonly number[], ys: readonly number[], pad = 0): Area {
  const [x, y] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}

export function objectBounds(object: EditorObject, sizeOfText: SizeOfText): Area {
  switch (object.type) {
    case 'text': {
      const { width, height } = sizeOfText(object);
      return { x: object.x, y: object.y, w: width, h: height };
    }
    case 'draw':
      return areaAround(object.points.filter((_, i) => i % 2 === 0), object.points.filter((_, i) => i % 2 === 1), object.width / 2);
    case 'line':
    case 'arrow':
      return areaAround([object.x1, object.x2], [object.y1, object.y2], Math.max(object.width, 4));
    case 'highlight':
      return areaAround(object.areas.flatMap(({ x, w }) => [x, x + w]), object.areas.flatMap(({ y, h }) => [y, y + h]));
    default: {
      const { x, y, w, h } = object;
      return { x, y, w, h };
    }
  }
}

export function moveObject(object: EditorObject, dx: number, dy: number): EditorObject {
  switch (object.type) {
    case 'draw':
      return { ...object, points: object.points.map((v, i) => v + (i % 2 === 0 ? dx : dy)) };
    case 'line':
    case 'arrow':
      return { ...object, x1: object.x1 + dx, y1: object.y1 + dy, x2: object.x2 + dx, y2: object.y2 + dy };
    case 'highlight':
      return { ...object, areas: object.areas.map((area) => ({ ...area, x: area.x + dx, y: area.y + dy })) };
    default:
      return { ...object, x: object.x + dx, y: object.y + dy };
  }
}

/** The box that can be dragged by its corners. */
function boxOf(object: EditorObject): Area | undefined {
  if (object.type === 'highlight') return object.areas.length === 1 ? object.areas[0] : undefined;
  return 'w' in object ? object : undefined;
}

interface PlacedHandle {
  id: Handle;
  x: number;
  y: number;
}

export const cornersOfArea = ({ x, y, w, h }: Area): PlacedHandle[] => [{ id: 'nw', x, y }, { id: 'ne', x: x + w, y }, { id: 'se', x: x + w, y: y + h }, { id: 'sw', x, y: y + h }];

export function handlesOf(object: EditorObject): PlacedHandle[] {
  if (object.type === 'line' || object.type === 'arrow') return [{ id: 'p1', x: object.x1, y: object.y1 }, { id: 'p2', x: object.x2, y: object.y2 }];
  const box = boxOf(object);
  return box ? cornersOfArea(box) : [];
}

/** Puts a corner at (px, py). */
export function resizeArea(box: Area, handle: Handle, px: number, py: number, keepsProportions: boolean): Area {
  const anchorX = handle === 'nw' || handle === 'sw' ? box.x + box.w : box.x;
  const anchorY = handle === 'nw' || handle === 'ne' ? box.y + box.h : box.y;
  let w = Math.max(SMALLEST, Math.abs(px - anchorX));
  let h = Math.max(SMALLEST, Math.abs(py - anchorY));
  if (keepsProportions) {
    const ratio = box.w / box.h;
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
  }
  return { x: px < anchorX ? anchorX - w : anchorX, y: py < anchorY ? anchorY - h : anchorY, w, h };
}

/** Puts a corner or an end at (px, py). Pictures, signatures and marks keep their proportions. */
export function resizeObject(object: EditorObject, handle: Handle, px: number, py: number): EditorObject {
  if (object.type === 'line' || object.type === 'arrow') return handle === 'p1' ? { ...object, x1: px, y1: py } : { ...object, x2: px, y2: py };
  const box = boxOf(object);
  if (!box) return object;
  const area = resizeArea(box, handle, px, py, object.type === 'image' || object.type === 'signature' || object.type === 'mark');
  return object.type === 'highlight' ? { ...object, areas: [area] } : ({ ...object, ...area } as EditorObject);
}

/** How far something has to be moved back so that a part of it stays on the page. */
export function backInReach({ x, y, w, h }: Area, width: number, height: number): [dx: number, dy: number] {
  const inside = (start: number, size: number, page: number): number => Math.min(page - WITHIN_REACH, Math.max(WITHIN_REACH - size, start)) - start;
  return [inside(x, w, width), inside(y, h, height)];
}

export function clampToPage(object: EditorObject, width: number, height: number, sizeOfText: SizeOfText): EditorObject {
  const [dx, dy] = backInReach(objectBounds(object, sizeOfText), width, height);
  return dx || dy ? moveObject(object, dx, dy) : object;
}
