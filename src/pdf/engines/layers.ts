/**
 * Where things that were added lie on a page, and how much of something else
 * is in the same place. In display space, like the things themselves. This
 * module must not import pdf-lib, because the editor uses it as well.
 */
import { markupBox, signatureToPoints, type Area, type EditorObject, type TextObject } from './annotations';

/** Areas that are filled, and lines as flat lists of x,y pairs. */
export interface Shape {
  areas?: readonly Area[];
  lines?: readonly (readonly number[])[];
}

/** Below this, two things only touch each other. */
export const NOTICEABLE = 0.15;

const ROUND = Array.from({ length: 33 }, (_, i) => (i * Math.PI) / 16);

export function shapeOf(object: EditorObject, sizeOf: (text: TextObject) => { width: number; height: number }): Shape {
  switch (object.type) {
    case 'text': {
      const { width, height } = sizeOf(object);
      return { areas: [{ x: object.x, y: object.y, w: width, h: height }] };
    }
    case 'draw':
      return { lines: [object.points] };
    case 'signature':
      return { lines: object.strokes.map((stroke) => signatureToPoints(object, stroke)) };
    case 'line':
    case 'arrow':
      return { lines: [[object.x1, object.y1, object.x2, object.y2]] };
    case 'highlight':
      return { areas: object.areas.map((area) => markupBox(object, area)) };
    case 'rect':
    case 'ellipse': {
      if (object.fill) return { areas: [object] };
      const { x, y, w, h } = object;
      return { lines: [object.type === 'rect' ? [x, y, x + w, y, x + w, y + h, x, y + h, x, y] : ROUND.flatMap((angle) => [x + (w / 2) * (1 + Math.cos(angle)), y + (h / 2) * (1 + Math.sin(angle))])] };
    }
    default:
      return { areas: [object] };
  }
}

const common = (from1: number, size1: number, from2: number, size2: number): number => Math.max(0, Math.min(from1 + size1, from2 + size2) - Math.max(from1, from2));
const shared = (a: Area, b: Area): number => common(a.x, a.w, b.x, b.w) * common(a.y, a.h, b.y, b.h);

/** The part of a line that is within an area, from 0 to 1. */
function partWithin(x1: number, y1: number, x2: number, y2: number, { x, y, w, h }: Area): number {
  let [from, to] = [0, 1];
  for (const [start, change, low, high] of [[x1, x2 - x1, x, x + w], [y1, y2 - y1, y, y + h]] as const) {
    if (change === 0) {
      if (start < low || start > high) return 0;
      continue;
    }
    const [a, b] = [(low - start) / change, (high - start) / change];
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return Math.max(0, to - from);
}

/** How much of two things is in the same place: 1 if the smaller one is completely within the other. */
export function overlap({ areas = [], lines = [] }: Shape, area: Area): number {
  const shares = areas.map((other) => shared(other, area) / Math.max(1e-6, Math.min(other.w * other.h, area.w * area.h)));
  let [length, within] = [0, 0];
  for (const points of lines) {
    for (let i = 0; i + 3 < points.length; i += 2) {
      const [x1, y1, x2, y2] = points.slice(i, i + 4) as [number, number, number, number];
      const size = Math.max(0.01, Math.hypot(x2 - x1, y2 - y1));
      length += size;
      within += size * partWithin(x1, y1, x2, y2, area);
    }
  }
  return Math.max(0, ...shares, length && within / Math.min(length, Math.min(area.w, area.h)));
}

/** How much of an area is covered, from 0 to 1. */
export const coverage = ({ areas = [] }: Shape, area: Area): number => Math.max(0, ...areas.map((other) => shared(other, area) / Math.max(1e-6, area.w * area.h)));
