/** Turns a drag over text into the areas of its lines, for highlights, underlines and strikethroughs. */
import type { Area } from '../../pdf/engines/annotations';
import { applyMatrix, invertMatrix } from '../../pdf/matrix';
import { areaAround } from './objects';
import type { ShownText } from './shownText';
import { wordAt } from './textLayout';
import { plainText } from './typing';

type Point = readonly [x: number, y: number];

/** How far from a text a drag can begin, in heights of a line. */
const REACH = 0.3;

interface Spot {
  text: ShownText;
  area: Area;
  offset: number;
  /** How far away the text is, in heights of a line. */
  distance: number;
}

/** What a rectangle in the text's own coordinates covers on the displayed page. */
function areaOf({ matrix }: ShownText, { s0, s1, top, bottom }: { s0: number; s1: number; top: number; bottom: number }): Area {
  const corners = [applyMatrix(matrix, s0, top), applyMatrix(matrix, s1, top), applyMatrix(matrix, s1, bottom), applyMatrix(matrix, s0, bottom)];
  return areaAround(corners.map(([x]) => x), corners.map(([, y]) => y));
}

function spotOf(text: ShownText, [x, y]: Point): Spot | undefined {
  const back = invertMatrix(text.matrix);
  if (!back) return undefined;
  const [s, t] = applyMatrix(back, x, y);
  const { frame, lineCount } = text.layout;
  const outside = (v: number, low: number, high: number): number => Math.max(low - v, 0, v - high);
  const distance = (Math.hypot(outside(s, frame.s0, frame.s1), outside(t, frame.bottom, frame.top)) * lineCount) / (frame.top - frame.bottom);
  return { text, area: areaOf(text, frame), offset: text.layout.hit(s, t).offset, distance };
}

const nearest = (spots: readonly Spot[], distance: (spot: Spot) => number): Spot | undefined =>
  spots.reduce<Spot | undefined>((best, spot) => (best && distance(best) <= distance(spot) ? best : spot), undefined);

const lines = (text: ShownText, a: number, b: number): Area[] => text.layout.boxes(Math.min(a, b), Math.max(a, b)).map((box) => areaOf(text, box));

/** Begins to mark text at a point. Undefined if there is none. */
export function markFrom(texts: readonly ShownText[], from: Point): { to: (point: Point) => Area[]; word: () => Area[] } | undefined {
  const at = (point: Point): Spot[] => texts.flatMap((text) => spotOf(text, point) ?? []);
  const start = nearest(at(from), ({ distance }) => distance);
  if (!start || start.distance > REACH) return undefined;
  return {
    to: (point) => between(texts, start, endOf(start, at(point), point)),
    word: () => lines(start.text, ...wordAt(plainText(start.text.text.chars), start.offset)),
  };
}

/** Where a drag that began at `start` ends. */
function endOf(start: Spot, spots: readonly Spot[], [, y]: Point): Spot {
  // Beside the text, the pointer is still in its column.
  const column = spots.filter(({ area }) => area.x < start.area.x + start.area.w && area.x + area.w > start.area.x);
  return nearest(spots.filter(({ distance }) => distance <= REACH), ({ distance }) => distance) ?? nearest(column, ({ area }) => Math.max(area.y - y, 0, y - area.y - area.h))!;
}

/** The lines from one place to another. */
function between(texts: readonly ShownText[], start: Spot, end: Spot): Area[] {
  if (start.text === end.text) return apart(lines(start.text, start.offset, end.offset));
  const [first, last] = start.area.y <= end.area.y ? [start, end] : [end, start];
  const left = Math.min(first.area.x, last.area.x);
  const right = Math.max(first.area.x + first.area.w, last.area.x + last.area.w);
  const middle = texts.filter((text) => {
    if (text === first.text || text === last.text) return false;
    const { x, y, w, h } = areaOf(text, text.layout.frame);
    return x < right && x + w > left && y >= first.area.y && y + h <= last.area.y + last.area.h;
  });
  return apart([
    ...lines(first.text, first.offset, first.text.layout.length),
    ...middle.flatMap((text) => lines(text, 0, text.layout.length)),
    ...lines(last.text, 0, last.offset),
  ]);
}

/** Lines that are close to each other share the space between them, so that no part is covered twice. */
function apart(areas: Area[]): Area[] {
  return areas.map((area, i) => {
    const overlap = (other: Area | undefined): number => {
      if (!other || other.x >= area.x + area.w || other.x + other.w <= area.x) return 0;
      const depth = Math.min(area.y + area.h, other.y + other.h) - Math.max(area.y, other.y);
      return depth > 0 && depth < Math.min(area.h, other.h) / 2 ? depth / 2 : 0;
    };
    const [above, below] = [overlap(areas[i - 1]), overlap(areas[i + 1])];
    return above || below ? { ...area, y: area.y + above, h: area.h - above - below } : area;
  });
}
