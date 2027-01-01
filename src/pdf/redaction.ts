/**
 * Pure geometry for the redaction workflow (no PDF.js / pdf-lib imports).
 * Coordinates: display space, y-down, points, origin top-left of the
 * displayed page (PDF.js viewport at scale 1).
 */
import type { RedactionTextItem } from './engines/redact';

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RedactionBox extends Area {
  id: string;
  page: number;
  /** Where the box came from, for display purposes. */
  source: 'manual' | 'search' | 'page';
}

/** Minimal shape of a PDF.js TextItem. */
export interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  height: number;
  /** The item ends a line (PDF.js). */
  hasEOL?: boolean;
  /** Vertical writing (e.g. Japanese columns): PDF.js then reports the run length as `height`. */
  vertical?: boolean;
}

export interface TextGeometry {
  vertical?: boolean;
  /** Baseline origin (display, y-down). */
  x: number;
  y: number;
  /** Baseline angle in radians (y-down, positive = clockwise). */
  angle: number;
  width: number;
  fontSize: number;
  /** Axis-aligned bounding box [x0, y0, x1, y1] (y-down). */
  bbox: [number, number, number, number];
}

export type Matrix = [number, number, number, number, number, number];

/** The matrix that applies `m2` first and then `m1`. */
export function multiply(m1: Matrix, m2: number[]): Matrix {
  return [
    m1[0] * m2[0]! + m1[2] * m2[1]!,
    m1[1] * m2[0]! + m1[3] * m2[1]!,
    m1[0] * m2[2]! + m1[2] * m2[3]!,
    m1[1] * m2[2]! + m1[3] * m2[3]!,
    m1[0] * m2[4]! + m1[2] * m2[5]! + m1[4],
    m1[1] * m2[4]! + m1[3] * m2[5]! + m1[5],
  ];
}

const ASCENT = 0.92;
const DESCENT = 0.28;

/** Geometry of a text item, optionally restricted to a fraction [from, to] of its run. */
export function textItemGeometry(item: TextItemLike, viewportTransform: number[], from = 0, to = 1): TextGeometry {
  const tx = multiply(viewportTransform as Matrix, item.transform);
  const fontSize = Math.hypot(tx[2], tx[3]) || Math.abs(item.height) || 1;
  const angle = Math.atan2(tx[1], tx[0]);
  const scale = Math.hypot(viewportTransform[0]!, viewportTransform[1]!) || 1;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  // "Up" direction perpendicular to the baseline (y-down coordinates).
  const vx = Math.sin(angle);
  const vy = -Math.cos(angle);
  const bboxOf = (corners: [number, number][]): [number, number, number, number] => {
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  if (item.vertical) {
    // The run goes down the column from the origin; across it, be generous
    // (glyphs may be centred on the origin or start at it).
    const run = Math.abs(item.height) * scale;
    const s0 = run * Math.max(0, from);
    const s1 = run * Math.max(from, to);
    const corners: [number, number][] = [];
    for (const sAlong of [s0, s1]) for (const across of [-0.75 * fontSize, 1.25 * fontSize]) corners.push([tx[4] - vx * sAlong + ux * across, tx[5] - vy * sAlong + uy * across]);
    return { x: tx[4], y: tx[5], angle, width: s1 - s0, fontSize, bbox: bboxOf(corners), vertical: true };
  }
  const fullWidth = Math.abs(item.width) * scale;
  const ox = tx[4] + ux * fullWidth * from;
  const oy = tx[5] + uy * fullWidth * from;
  const width = fullWidth * Math.max(0, to - from);
  const corners: [number, number][] = [
    [ox - vx * fontSize * DESCENT, oy - vy * fontSize * DESCENT],
    [ox + ux * width - vx * fontSize * DESCENT, oy + uy * width - vy * fontSize * DESCENT],
    [ox + vx * fontSize * ASCENT, oy + vy * fontSize * ASCENT],
    [ox + ux * width + vx * fontSize * ASCENT, oy + uy * width + vy * fontSize * ASCENT],
  ];
  return { x: ox, y: oy, angle, width, fontSize, bbox: bboxOf(corners) };
}

export function boxIntersects(bbox: [number, number, number, number], box: Area, padding = 1): boolean {
  return bbox[0] < box.x + box.w + padding && bbox[2] > box.x - padding && bbox[1] < box.y + box.h + padding && bbox[3] > box.y - padding;
}

/**
 * Splits a page's text into items that may stay searchable (entirely outside
 * every box) and items that are removed. Removal is conservative: an item
 * that touches a box at all is dropped completely.
 */
export function partitionTextItems(
  items: TextItemLike[],
  boxes: Area[],
  viewportTransform: number[],
  pageHeight: number,
): { keep: RedactionTextItem[]; removed: number } {
  const keep: RedactionTextItem[] = [];
  let removed = 0;
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const g = textItemGeometry(item, viewportTransform);
    if (boxes.some((b) => boxIntersects(g.bbox, b, 1.5))) {
      removed++;
      continue;
    }
    // The invisible text layer is horizontal; vertical columns are left out rather than misplaced.
    if (g.vertical) continue;
    keep.push({ text: item.str, x: g.x, y: pageHeight - g.y, width: g.width, height: g.fontSize, angle: -g.angle });
  }
  return { keep, removed };
}
