/**
 * Links and markings lie above a page as areas of their own, and the file does
 * not say to what they belong. Here they go where the words and pictures below
 * them went.
 */
import { PDFDict, PDFRef, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import type { Box } from '../engines/geometry';
import { markupDrawing, markupLook } from '../engines/markupLook';
import { getArray, getName, name } from '../text/pdfObjects';
import { dropAnnotations, transform } from './change';
import type { NoteChange } from './model';
import { areasOf, type NoteReader } from './read';

/** Something on a page, and where it is now. Undefined if it is gone. */
export interface Moved {
  before: Box;
  after: Box | undefined;
}

export interface MovedLetter extends Moved {
  /** The same for all letters that stand on one line now. */
  line: string;
}

export interface PageMoves {
  /** All letters of the page, if any of them changed. */
  letters: () => readonly MovedLetter[];
  /** The pictures that changed. */
  pictures: readonly Moved[];
}

const BOUND = new Set(['Link', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Redact']);
/** Movements smaller than this, in points, are none. */
const STILL = 0.05;
/** A link belongs to a picture if the two have this much in common. */
const SAME_AREA = 0.6;
/** Links that are this much wider than their words, in heights of a letter, are buttons. */
const BUTTON = 0.5;

/** What happens to an annotation: all of it moves, or it has other areas from now on. None means that it is gone. */
type Fate = { dx: number; dy: number } | { areas: Box[] };

export interface Followed {
  /** What is not there any more, and may still be mentioned somewhere. */
  gone: PDFRef[];
  /** Links have a copy for every further line, by what they are copies of. */
  copies: Map<PDFDict, PDFDict>;
}

/** What someone has put somewhere by hand stays there. */
export function followContents(doc: PDFDocument, page: number, reader: NoteReader, { letters, pictures }: PageMoves, changes: readonly NoteChange[] = []): Followed {
  const copies = new Map<PDFDict, PDFDict>();
  const isPlaced = new Set(changes.flatMap(({ id, area }) => (area ? [id] : [])));
  const notes = reader.page(page).filter(({ info }) => !isPlaced.has(info.id)).flatMap(({ parts, others }) => {
    const bound = parts.filter(({ dict }) => BOUND.has(getName(dict, 'Subtype') ?? ''));
    return bound.length ? [{ bound, free: parts.filter((part) => !bound.includes(part)), others }] : [];
  });
  if (!notes.length) return { gone: [], copies };
  const all = letters();
  const changed = all.filter((letter) => !isStill(letter));
  const gone = new Set<PDFDict>();
  for (const { bound, free, others } of notes) {
    const fates = bound.map(({ dict }) => {
      const areas = areasOf(dict);
      return { dict, areas, fate: withLetters(areas, all, changed, getName(dict, 'Subtype') === 'Link') ?? (getName(dict, 'Subtype') === 'Link' ? withPicture(areas, pictures) : undefined) };
    });
    const isGone = ({ fate }: { fate: Fate | undefined }): boolean => fate !== undefined && 'areas' in fate && !fate.areas.length;
    if (fates.every(isGone)) {
      // What people wrote about some words goes with the words.
      for (const { dict } of [...bound, ...free, ...others]) gone.add(dict);
      continue;
    }
    for (const entry of fates) {
      if (isGone(entry)) gone.add(entry.dict);
      else if (entry.fate) settle(entry.dict, entry.fate, copies);
    }
    const main = fates.find((entry) => entry.fate && !isGone(entry));
    if (!main) continue;
    const now = 'areas' in main.fate! ? main.fate.areas : undefined;
    const shift = (at: 0 | -1, x: 0 | 2, y: 1 | 3): [number, number] => {
      const [from, to] = [main.areas.at(at)!, now?.at(at)];
      return to ? [to[x] - from[x], to[y] - from[y]] : [(main.fate as { dx: number }).dx, (main.fate as { dy: number }).dy];
    };
    // The window of a note stands at its beginning, and the mark for new words at the end of the old ones.
    for (const { dict } of others) transform(dict, [1, 0, 0, 1, ...shift(0, 0, 3)]);
    for (const { dict } of free) transform(dict, [1, 0, 0, 1, ...shift(-1, 2, 1)]);
  }
  addCopies(doc, page, copies);
  return { gone: dropAnnotations(doc, page, gone), copies };
}

const shiftOf = ({ before, after }: Moved): [number, number] | undefined => {
  if (!after) return undefined;
  const [dx, dy] = [after[0] - before[0], after[1] - before[1]];
  return Math.abs(after[2] - before[2] - dx) < STILL && Math.abs(after[3] - before[3] - dy) < STILL ? [dx, dy] : undefined;
};
const isStill = (moved: Moved): boolean => {
  const shift = shiftOf(moved);
  return shift !== undefined && Math.abs(shift[0]) < STILL && Math.abs(shift[1]) < STILL;
};

const join = (boxes: readonly Box[]): Box => [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
const isIn = (area: Box) => ({ before }: Moved): boolean => {
  const [x, y] = [(before[0] + before[2]) / 2, (before[1] + before[3]) / 2];
  return x > area[0] && x < area[2] && y > area[1] && y < area[3];
};

/** Undefined if none of the letters in the areas changed. */
function withLetters(areas: readonly Box[], all: readonly MovedLetter[], changed: readonly MovedLetter[], isLink: boolean): Fate | undefined {
  if (!areas.some((area) => changed.some(isIn(area)))) return undefined;
  const inside = areas.map((area) => all.filter(isIn(area)));
  const shifts = inside.flat().map(shiftOf);
  const [first] = shifts;
  if (first && shifts.every((shift) => shift && Math.abs(shift[0] - first[0]) < STILL && Math.abs(shift[1] - first[1]) < STILL)) return { dx: first[0], dy: first[1] };

  const lines = new Map<string, { area: Box; old: Box; now: Box[] }>();
  const places: (Box | string)[] = [];
  for (const [i, own] of inside.entries()) {
    const area = areas[i]!;
    // Nobody knows what such a part belongs to.
    if (!own.length) places.push(area);
    const old = join(own.map(({ before }) => before));
    const left = own.flatMap(({ after }) => (after ? [after] : []));
    const isButton = isLink && Math.min(old[0] - area[0], area[2] - old[2]) > BUTTON * (old[3] - old[1]);
    if (isButton && left.length && left.every((box) => box[0] >= area[0] && box[1] >= area[1] && box[2] <= area[2] && box[3] <= area[3])) {
      places.push(area);
      continue;
    }
    for (const { after, line } of own) {
      if (!after) continue;
      const known = lines.get(line);
      if (known) known.now.push(after);
      else {
        lines.set(line, { area, old, now: [after] });
        places.push(line);
      }
    }
  }
  return {
    areas: places.map((place) => {
      if (typeof place !== 'string') return place;
      const { area, old, now } = lines.get(place)!;
      const box = join(now);
      return [box[0] + area[0] - old[0], box[1] + area[1] - old[1], box[2] + area[2] - old[2], box[3] + area[3] - old[3]];
    }),
  };
}

/** A link on a picture goes with it. */
function withPicture(areas: readonly Box[], pictures: readonly Moved[]): Fate | undefined {
  const size = (box: Box): number => Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
  const [area] = areas;
  if (!area || areas.length > 1) return undefined;
  const picture = pictures.find(({ before }) => {
    const common: Box = [Math.max(area[0], before[0]), Math.max(area[1], before[1]), Math.min(area[2], before[2]), Math.min(area[3], before[3])];
    return common[2] > common[0] && common[3] > common[1] && size(common) > SAME_AREA * Math.max(size(area), size(before));
  });
  if (!picture || isStill(picture)) return undefined;
  const { before, after } = picture;
  if (!after) return { areas: [] };
  const scale = (value: number, axis: 0 | 1): number => after[axis] + ((value - before[axis]) * (after[axis + 2]! - after[axis])) / (before[axis + 2]! - before[axis]);
  return { areas: [[scale(area[0], 0), scale(area[1], 1), scale(area[2], 0), scale(area[3], 1)]] };
}

const round = (value: number): number => Math.round(value * 100) / 100 || 0;

function settle(annotation: PDFDict, fate: Fate, copies: Map<PDFDict, PDFDict>): void {
  if (!('areas' in fate)) return transform(annotation, [1, 0, 0, 1, fate.dx, fate.dy]);
  const { context } = annotation;
  const areas = fate.areas.map((area) => area.map(round) as Box);
  const set = (dict: PDFDict, key: string, value: number[]): void => dict.set(name(key), context.obj(value));
  if (getName(annotation, 'Subtype') === 'Link') {
    // Some viewers only know the rectangle of a link, so every line gets its own.
    for (const key of ['QuadPoints', 'AP']) annotation.delete(name(key));
    for (const [i, area] of areas.entries()) {
      const link = i ? annotation.clone(context) : annotation;
      set(link, 'Rect', area);
      if (!i) continue;
      link.delete(name('StructParent'));
      copies.set(link, annotation);
    }
    return;
  }
  set(annotation, 'QuadPoints', areas.flatMap(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0]));
  const look = markupLook(annotation);
  const rect = join(look ? [...areas, look.box] : areas).map(round);
  set(annotation, 'Rect', rect);
  if (look) annotation.set(name('AP'), context.obj({ N: context.register(markupDrawing(context, { ...look, box: rect as Box })) }));
}

/** Lists copies right above what they were made from. */
function addCopies(doc: PDFDocument, page: number, copies: ReadonlyMap<PDFDict, PDFDict>): void {
  if (!copies.size) return;
  const { context } = doc;
  const { node } = doc.getPage(page);
  const list: PDFObject[] = (getArray(node, 'Annots')?.asArray() ?? []).flatMap((entry) => {
    const annotation = context.lookup(entry);
    return [entry, ...[...copies].flatMap(([copy, original]) => (original === annotation ? [context.register(copy)] : []))];
  });
  node.set(name('Annots'), context.obj(list));
}
