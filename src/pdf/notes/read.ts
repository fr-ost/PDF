/** Reads the comments, markings, drawings, stamps and links of a page, each with everything that belongs to it. */
import { PDFArray, PDFDict, PDFNumber, PDFRef, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import type { Area } from '../engines/annotations';
import { displayToUserMatrix, getPageGeometry, type Box, type PageGeometry } from '../engines/geometry';
import type { Shape } from '../engines/layers';
import { UPRIGHT, rectOf, uprightTurn } from '../engines/overlays';
import { destinationResolver, type DestinationResolver } from '../engines/prune';
import { addressCompleter } from '../engines/webAddresses';
import { UNSEEN, textOf } from '../forms/fields';
import { applyMatrix, invertMatrix, multiplyMatrix, type Matrix } from '../matrix';
import { asNumber, getArray, getDict, getName, getNumber, getNumbers, lookup } from '../text/pdfObjects';
import type { NoteInfo, NoteKind, NoteReply } from './model';

const KINDS: Readonly<Record<string, NoteKind>> = {
  Text: 'comment', Highlight: 'highlight', Underline: 'underline', Squiggly: 'squiggly', StrikeOut: 'strike', Caret: 'insertion',
  FreeText: 'textBox', Ink: 'drawing', Line: 'line', PolyLine: 'line', Square: 'rectangle', Circle: 'ellipse', Polygon: 'polygon', Stamp: 'stamp',
  Redact: 'redaction', FileAttachment: 'file', Sound: 'media', Movie: 'media', Screen: 'media', RichMedia: 'media', '3D': 'media', Watermark: 'watermark', Link: 'link',
};
const MARKINGS: ReadonlySet<NoteKind> = new Set(['highlight', 'underline', 'squiggly', 'strike']);
/** These mark a place, and have the size that viewers give them. */
const PLACES: ReadonlySet<NoteKind> = new Set(['comment', 'file', 'insertion']);
/** /F: always the same size on the screen. */
const SAME_SIZE = 8;
/** How large viewers draw an icon. */
const ICON = 20;
/** Smaller things cannot be seen. */
const SMALLEST = 1;
/** Lines further out than this do not belong to the drawing any more. */
const ASTRAY = 6;
const CIRCLE = Array.from({ length: 33 }, (_, i) => (i * Math.PI) / 16);

/** An annotation in the list of a page. */
export interface Entry {
  /** Its place in the list. */
  index: number;
  dict: PDFDict;
  ref?: PDFRef;
}

/** A note, and all annotations that it is made of. */
export interface Note {
  info: NoteInfo;
  /** The one that says what it is, and those that are one with it. */
  parts: Entry[];
  /** Answers and windows. */
  others: Entry[];
}

const coordinates = (object: PDFObject | undefined): number[] => (object instanceof PDFArray ? Array.from({ length: object.size() }, (_, i) => asNumber(object.lookup(i)) ?? NaN) : []);
/** An even number of numbers, or nothing. */
const points = (object: PDFObject | undefined, least = 4): number[] | undefined => {
  const list = coordinates(object);
  const whole = list.slice(0, list.length - (list.length % 2));
  return whole.length >= least && whole.every(Number.isFinite) ? whole : undefined;
};

/** What is marked or linked: a list of areas on the page, or all of its rectangle. */
export function areasOf(annotation: PDFDict): Box[] {
  const rect = rectOf(annotation);
  if (!rect) return [];
  const corners = points(lookup(annotation, 'QuadPoints'), 8) ?? [];
  const areas = Array.from({ length: corners.length >> 3 }, (_, i): Box => {
    const own = corners.slice(8 * i, 8 * i + 8);
    const [xs, ys] = [own.filter((_, k) => k % 2 === 0), own.filter((_, k) => k % 2 === 1)];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  // Viewers do not use areas that lie somewhere else.
  const isOwn = areas.every(([x0, y0, x1, y1]) => x0 > rect[0] - ASTRAY && y0 > rect[1] - ASTRAY && x1 < rect[2] + ASTRAY && y1 < rect[3] + ASTRAY);
  return areas.length && isOwn ? areas : [rect];
}

/** The parts of what it says that someone wrote. */
const written = (dict: PDFDict, key: string): string | undefined => textOf(lookup(dict, key))?.replace(/\r\n?/g, '\n').trim() || undefined;

export class NoteReader {
  private readonly resolve: DestinationResolver;
  private readonly complete: (address: string) => string;
  private pages: Map<PDFObject, number> | undefined;
  private readonly names = new WeakMap<PDFDict, string>();

  constructor(private readonly doc: PDFDocument) {
    this.resolve = destinationResolver(doc);
    this.complete = addressCompleter(doc);
  }

  /** The notes of a page that can be seen, from bottom to top. `copies` are parts of a link on further lines, by what they are copies of. */
  page(index: number, copies: ReadonlyMap<PDFDict, PDFDict> = new Map()): Note[] {
    const leaf = this.doc.getPage(index);
    const entries = entriesOf(leaf.node);
    if (!entries.length) return [];
    const geometry = getPageGeometry(leaf);
    const places = new Places(geometry);
    return threadsOf(entries, copies).flatMap(({ root, group, others }) => {
      const parts = [root, ...group];
      const seen = parts.flatMap(({ dict }) => places.of(dict) ?? []);
      const kind = KINDS[getName(root.dict, 'Subtype') ?? ''];
      if (!kind || !seen.length) return [];
      const { dict } = root;
      const replies = others.flatMap((entry) => replyOf(entry.dict) ?? []);
      const [author, text, file] = [written(dict, 'T'), kind === 'link' ? undefined : written(dict, 'Contents'), kind === 'file' ? fileName(dict) : undefined];
      const info: NoteInfo = {
        id: root.ref ? `${root.ref.objectNumber} ${root.ref.generationNumber}` : this.nameOf(root),
        kind,
        box: around(seen.map(({ area }) => area)),
        shape: joined(seen.map(({ shape }) => shape)),
        grip: seen.some(({ grip }) => grip === 'none') || (kind === 'link' && seen.length > 1) ? 'none' : seen.some(({ grip }) => grip === 'move') ? 'move' : 'resize',
        ...(seen[0]!.isIcon && { isIcon: true }),
        ...(author && { author }),
        ...(text && { text }),
        ...(replies.length && { replies }),
        ...(file && { file }),
        ...(kind === 'link' && this.targetOf(dict)),
      };
      return [{ info, parts, others }];
    });
  }

  /** What stands directly in the list is known by its first place there, also when others are gone. */
  private nameOf({ dict, index }: Entry): string {
    const known = this.names.get(dict);
    if (known === undefined) this.names.set(dict, `#${index}`);
    return known ?? `#${index}`;
  }

  /** What a link opens. Undefined for programs, other files and the like. */
  private targetOf(link: PDFDict): Pick<NoteInfo, 'url' | 'page'> | undefined {
    const action = getDict(link, 'A');
    const kind = getName(action, 'S');
    if (kind === 'URI') {
      const url = textOf(lookup(action, 'URI'));
      return url === undefined ? undefined : { url: this.complete(url) };
    }
    const target = this.resolve(lookup(link, 'Dest') ?? (kind === 'GoTo' ? lookup(action, 'D') : undefined))?.get(0);
    if (!target) return undefined;
    this.pages ??= new Map(this.doc.getPages().map(({ ref }, i) => [ref, i]));
    const page = target instanceof PDFNumber ? target.asNumber() : this.pages.get(target);
    return page === undefined || page < 0 || page >= this.doc.getPageCount() ? undefined : { page };
  }
}

function entriesOf(page: PDFDict): Entry[] {
  const list = getArray(page, 'Annots');
  const known = new Set<PDFDict>();
  return Array.from({ length: list?.size() ?? 0 }, (_, index) => index).flatMap((index): Entry[] => {
    const ref = list!.get(index);
    const dict = page.context.lookup(ref);
    if (!(dict instanceof PDFDict) || known.has(dict)) return [];
    known.add(dict);
    return [{ index, dict, ...(ref instanceof PDFRef && { ref }) }];
  });
}

interface Thread {
  root: Entry;
  /** Other parts of the same marking, such as the words that go when new ones are written in their place. */
  group: Entry[];
  others: Entry[];
}

/** Puts together what belongs together, in the order of the list. */
function threadsOf(entries: readonly Entry[], copies: ReadonlyMap<PDFDict, PDFDict>): Thread[] {
  const byDict = new Map(entries.map((entry) => [entry.dict, entry]));
  const windows = new Map(entries.flatMap(({ dict }) => {
    const window = getDict(dict, 'Popup');
    return window ? [[window, dict] as const] : [];
  }));
  const isWindow = ({ dict }: Entry): boolean => getName(dict, 'Subtype') === 'Popup';
  const above = (entry: Entry): Entry | undefined => {
    const dict = copies.get(entry.dict) ?? (isWindow(entry) ? getDict(entry.dict, 'Parent') ?? windows.get(entry.dict) : getDict(entry.dict, 'IRT'));
    return dict && byDict.get(dict);
  };
  const threads = new Map<Entry, Thread>();
  const pending: [Entry, Entry, boolean][] = [];
  for (const entry of entries) {
    const line = [entry];
    for (let next = above(entry); next; next = above(next)) {
      // Answers of damaged files can go round in circles.
      if (line.includes(next)) {
        line.push(line.slice(line.indexOf(next)).reduce((first, other) => (other.index < first.index ? other : first)));
        break;
      }
      line.push(next);
    }
    const root = line.at(-1)!;
    if (root === entry) threads.set(entry, { root, group: [], others: [] });
    else pending.push([root, entry, !isWindow(entry) && line.slice(0, -1).every(({ dict }) => copies.has(dict) || getName(dict, 'RT') === 'Group')]);
  }
  for (const [root, entry, isPart] of pending) threads.get(root)![isPart ? 'group' : 'others'].push(entry);
  return [...threads.values()];
}

/** What someone wrote as an answer. Marks that a comment was dealt with are none. */
function replyOf(dict: PDFDict): NoteReply | undefined {
  const [author, text] = [written(dict, 'T'), written(dict, 'Contents')];
  return !text || getName(dict, 'Subtype') === 'Popup' || lookup(dict, 'StateModel') ? undefined : { ...(author && { author }), text };
}

function fileName(dict: PDFDict): string | undefined {
  const file = getDict(dict, 'FS');
  return file ? written(file, 'UF') ?? written(file, 'F') : written(dict, 'FS');
}

interface Place {
  area: Area;
  shape: Shape;
  grip: NoteInfo['grip'];
  isIcon: boolean;
}

/** Works out where things are on the displayed page. */
class Places {
  private readonly toDisplay: Matrix;

  constructor(private readonly geometry: PageGeometry) {
    this.toDisplay = invertMatrix(displayToUserMatrix(geometry))!;
  }

  /** Undefined if it cannot be seen. */
  of(dict: PDFDict): Place | undefined {
    const rect = rectOf(dict);
    const flags = getNumber(dict, 'F') ?? 0;
    const kind = KINDS[getName(dict, 'Subtype') ?? ''];
    if (!rect || !kind || flags & UNSEEN) return undefined;
    const isIcon = (kind === 'comment' || kind === 'file') && !lookup(getDict(dict, 'AP'), 'N');
    const [left, bottom, right, top] = isIcon ? [rect[0], rect[3] - ICON, rect[0] + ICON, rect[3]] : rect;
    const turn = flags & UPRIGHT ? uprightTurn(rect, this.geometry.rotation) : undefined;
    const toDisplay = turn ? multiplyMatrix(turn, this.toDisplay) : this.toDisplay;
    const area = this.areaOf([left, bottom, right, top], toDisplay);
    const { width, height } = this.geometry;
    if (area.x >= width || area.y >= height || area.x + area.w <= 0 || area.y + area.h <= 0) return undefined;
    const shape = this.shapeOf(dict, kind, area, toDisplay);
    if ((shape.lines ? Math.max : Math.min)(area.w, area.h) < SMALLEST) return undefined;
    const grip = MARKINGS.has(kind) || (shape.areas?.length ?? 0) > 1 ? 'none' : PLACES.has(kind) || flags & SAME_SIZE || (turn && this.geometry.rotation) ? 'move' : 'resize';
    return { area, shape, grip, isIcon };
  }

  /** Points on the displayed page, measured from above. */
  private show(list: readonly number[], toDisplay: Matrix): number[] {
    return Array.from({ length: list.length >> 1 }, (_, i) => applyMatrix(toDisplay, list[2 * i]!, list[2 * i + 1]!)).flatMap(([x, y]) => [x, this.geometry.height - y]);
  }

  private areaOf(list: readonly number[], toDisplay: Matrix): Area {
    const shown = this.show(list, toDisplay);
    const [xs, ys] = [shown.filter((_, i) => i % 2 === 0), shown.filter((_, i) => i % 2 === 1)];
    const [x, y] = [Math.min(...xs), Math.min(...ys)];
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  private shapeOf(dict: PDFDict, kind: NoteKind, area: Area, toDisplay: Matrix): Shape {
    const isNear = (list: readonly number[]): boolean =>
      list.every((v, i) => (i % 2 ? v >= area.y - ASTRAY && v <= area.y + area.h + ASTRAY : v >= area.x - ASTRAY && v <= area.x + area.w + ASTRAY));
    const filled = coordinates(lookup(dict, 'IC')).length > 0;
    const show = (object: PDFObject | undefined, isClosed = false): number[] | undefined => {
      const own = points(object);
      const shown = own && this.show(own, toDisplay);
      return shown && isNear(shown) ? [...shown, ...(isClosed ? shown.slice(0, 2) : [])] : undefined;
    };
    const along = (lines: readonly (number[] | undefined)[]): Shape => (lines.length && lines.every((line) => line !== undefined) ? { lines } : { areas: [area] });
    const { x, y, w, h } = area;
    switch (kind) {
      case 'highlight':
      case 'underline':
      case 'squiggly':
      case 'strike':
      case 'redaction':
      case 'link':
        return { areas: areasOf(dict).map((own) => this.areaOf(own, toDisplay)) };
      case 'drawing': {
        const list = getArray(dict, 'InkList');
        return along(Array.from({ length: list?.size() ?? 0 }, (_, i) => show(list!.lookup(i))));
      }
      case 'line':
        return along([show(lookup(dict, 'L') ?? lookup(dict, 'Vertices'))]);
      case 'polygon':
        return filled ? { areas: [area] } : along([show(lookup(dict, 'Vertices'), true)]);
      case 'textBox': {
        // What is between the box of a callout and its line belongs to the page.
        const line = show(lookup(dict, 'CL'));
        const [[x0, y0, x1, y1], [left = 0, top = 0, right = 0, bottom = 0]] = [rectOf(dict)!, getNumbers(dict, 'RD', 4) ?? []];
        const isInside = x1 - right > x0 + left && y1 - top > y0 + bottom;
        return line && isInside ? { areas: [this.areaOf([x0 + left, y0 + bottom, x1 - right, y1 - top], toDisplay)], lines: [line] } : { areas: [area] };
      }
      case 'rectangle':
        return filled ? { areas: [area] } : { lines: [[x, y, x + w, y, x + w, y + h, x, y + h, x, y]] };
      case 'ellipse':
        return filled ? { areas: [area] } : { lines: [CIRCLE.flatMap((angle) => [x + (w / 2) * (1 + Math.cos(angle)), y + (h / 2) * (1 + Math.sin(angle))])] };
      default:
        return { areas: [area] };
    }
  }
}

function around(areas: readonly Area[]): Area {
  const [x, y] = [Math.min(...areas.map((a) => a.x)), Math.min(...areas.map((a) => a.y))];
  return { x, y, w: Math.max(...areas.map((a) => a.x + a.w)) - x, h: Math.max(...areas.map((a) => a.y + a.h)) - y };
}

function joined(shapes: readonly Shape[]): Shape {
  const [areas, lines] = [shapes.flatMap((shape) => shape.areas ?? []), shapes.flatMap((shape) => shape.lines ?? [])];
  return { ...(areas.length && { areas }), ...(lines.length && { lines }) };
}
