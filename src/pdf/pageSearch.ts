/**
 * Finds words on a page, for the redaction workflow: in its text and in its
 * annotations (form fields, notes, stamps, links).
 */
import type { PDFPageProxy } from 'pdfjs-dist';
import { pageGlyphs, type Glyph, type Operators } from './glyphs';
import { textItemGeometry, type Area, type TextGeometry, type TextItemLike } from './redaction';
import { readableAddress, type TextFinder, type TextMatch } from './textSearch';

/** The runs of text that a page draws. */
export async function pageTextItems(page: PDFPageProxy): Promise<TextItemLike[]> {
  const { items, styles } = await page.getTextContent();
  return items.flatMap((item) => ('str' in item ? [{ ...item, transform: item.transform as number[], vertical: !!styles[item.fontName]?.vertical }] : []));
}

interface JoinedText {
  items: TextItemLike[];
  viewportTransform: number[];
  text: string;
  /** For each character of `text`: the item it comes from (-1 for inserted separators) and its index there. */
  item: number[];
  char: number[];
}

/**
 * Joins text items into one string, so words split across items (bold first
 * name, line breaks, kerning) can be found. A space or line break is inserted
 * where the layout shows one but the text has none. Where items overlap, the
 * word may go on or end: a soft hyphen allows both.
 */
function joinItems(items: TextItemLike[], viewportTransform: number[]): JoinedText {
  const out: JoinedText = { items, viewportTransform, text: '', item: [], char: [] };
  const push = (ch: string, item: number, char: number) => {
    out.text += ch;
    out.item.push(item);
    out.char.push(char);
  };
  let prev: { g: TextGeometry; eol: boolean } | null = null;
  const endsWithSpace = () => /\s/.test(out.text.charAt(out.text.length - 1));
  items.forEach((it, index) => {
    if (!it.str) {
      if (it.hasEOL && out.text && !endsWithSpace()) push('\n', -1, -1);
      return;
    }
    const g = textItemGeometry(it, viewportTransform);
    if (prev && out.text && !endsWithSpace() && !/^\s/.test(it.str)) {
      const [along, across] = distance(prev.g, g);
      const gap = along - prev.g.width;
      if (prev.eol || Math.abs(across) >= 0.5 * g.fontSize) push('\n', -1, -1);
      else if (Math.abs(gap) > 0.2 * g.fontSize) push(gap < 0 && along > 0 ? '\u00ad' : ' ', -1, -1);
    }
    for (let c = 0; c < it.str.length; c++) push(it.str[c]!, index, c);
    prev = { g, eol: !!it.hasEOL };
  });
  return out;
}

/** The direction in which a text runs. */
function direction({ angle, vertical }: TextGeometry): [number, number] {
  return vertical ? [-Math.sin(angle), Math.cos(angle)] : [Math.cos(angle), Math.sin(angle)];
}

/** How far a text starts from the start of another one: in the direction of the other one, and across it. */
function distance(from: TextGeometry, to: TextGeometry): [number, number] {
  const [ux, uy] = direction(from);
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  return [dx * ux + dy * uy, dy * ux - dx * uy];
}

const DISPLAY_SPACE = [1, 0, 0, 1, 0, 0];

/** Compared without spaces: many of them are gaps that nothing is drawn for. */
const letters = (text: string): string => text.normalize('NFKD').replace(/[\s\u00ad]/g, '');

interface DrawnLetters extends TextGeometry {
  text: string;
}

const drawnLetters = (glyph: Glyph): DrawnLetters => ({ ...textItemGeometry(glyph, DISPLAY_SPACE), text: letters(glyph.str) });

/** The part of an item that some of its characters take up, as fractions of its length. All of it if that cannot be told. */
function partOfItem(item: TextItemLike, start: number, end: number, run: TextGeometry, drawn: DrawnLetters[]): [number, number] {
  const wanted = letters(item.str);
  const skipped = letters(item.str.slice(0, start)).length;
  const count = letters(item.str.slice(start, end)).length;
  if (count === 0 || count === wanted.length || run.width === 0) return [0, 1];
  for (let i = 0; i < drawn.length; i++) {
    if (Math.hypot(drawn[i]!.x - run.x, drawn[i]!.y - run.y) > 0.05 * run.fontSize) continue;
    // The item starts here. Are the next letters its own?
    let last = i;
    for (let length = 0; last < drawn.length && length < wanted.length; last++) length += drawn[last]!.text.length;
    const own = drawn.slice(i, last);
    // Right-to-left text is drawn from its end.
    for (const reading of [own, own.toReversed()]) {
      if (reading.map(({ text }) => text).join('') !== wanted) continue;
      let position = -skipped;
      const used = reading.filter(({ text }) => (position += text.length) > 0 && position - text.length < count);
      const starts = used.map((letter) => distance(run, letter)[0]);
      const ends = used.map((letter, k) => starts[k]! + letter.width);
      return [Math.min(...starts) / run.width, Math.max(...ends) / run.width];
    }
  }
  return [0, 1];
}

/**
 * How far to cover the line before and after a word. Letters can reach beyond
 * their own width, for example in italics. The words beside it stay free.
 */
function room(word: TextGeometry, drawn: DrawnLetters[]): [before: number, after: number] {
  let [before, after] = [0.35 * word.fontSize, 0.35 * word.fontSize];
  for (const letter of drawn) {
    const [along, across] = distance(word, letter);
    if (!letter.text || Math.abs(across) > 0.5 * word.fontSize) continue;
    const isBefore = along < 0;
    const gap = isBefore ? -along - letter.width : along - word.width;
    // Without a space between them, it is safer to cover what comes next as well.
    if (gap < 0.15 * word.fontSize) continue;
    if (isBefore) before = Math.min(before, 0.8 * gap);
    else after = Math.min(after, 0.8 * gap);
  }
  return [before, after];
}

/** Areas that cover a match: one, or several if it goes over more than one line. */
function matchAreas({ items, viewportTransform, ...joined }: JoinedText, match: TextMatch, drawn: DrawnLetters[]): Area[] {
  // Characters of each item that belong to the match.
  const ranges = new Map<number, [number, number]>();
  for (let k = match.start; k < match.end; k++) {
    const [index, char] = [joined.item[k]!, joined.char[k]!];
    if (index >= 0) ranges.set(index, [ranges.get(index)?.[0] ?? char, char + 1]);
  }
  const areas: Area[] = [];
  let previous: TextGeometry | undefined;
  for (const [index, [start, end]] of ranges) {
    const item = items[index]!;
    const run = textItemGeometry(item, viewportTransform);
    const g = textItemGeometry(item, viewportTransform, ...partOfItem(item, start, end, run, drawn));
    const edge = 0.08 * g.fontSize;
    const [before, after] = room(g, drawn).map((length) => length - edge) as [number, number];
    const [ux, uy] = direction(g);
    let [x0, y0, x1, y1] = [
      g.bbox[0] - edge - Math.max(ux * before, -ux * after),
      g.bbox[1] - edge - Math.max(uy * before, -uy * after),
      g.bbox[2] + edge + Math.max(ux * after, -ux * before),
      g.bbox[3] + edge + Math.max(uy * after, -uy * before),
    ];
    if (previous && Math.abs(distance(previous, g)[1]) < 0.5 * g.fontSize) {
      const { x, y, w, h } = areas.pop()!;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + w), Math.max(y1, y + h)];
    }
    areas.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    previous = g;
  }
  return areas;
}

/** What PDF.js tells about an annotation, as far as it can hold words. */
interface Annotation {
  id: string;
  subtype: string;
  rect: [number, number, number, number];
  hasAppearance?: boolean;
  contentsObj?: { str: string };
  richText?: { str: string } | null;
  fieldType?: string;
  fieldValue?: string | string[] | null;
  options?: { displayValue: string }[];
  alternativeText?: string;
  /** The address of a link as it is in the file. */
  unsafeUrl?: string;
  file?: { filename?: string; description?: string };
}

/** Words that an annotation holds besides those it draws: the text of a note, the value of a field, the address of a link. */
function annotationTexts(a: Annotation): string[] {
  const values = a.fieldType === 'Btn' ? [] : [a.fieldValue].flat();
  const texts = [...values, ...(a.options ?? []).map((o) => o.displayValue), a.alternativeText, a.contentsObj?.str, a.richText?.str, a.unsafeUrl, readableAddress(a.unsafeUrl ?? ''), a.file?.filename, a.file?.description];
  return texts.filter((text) => typeof text === 'string');
}

/**
 * Looks for several words on a page. Returns the matches of each, a match being
 * the areas that cover it. An annotation is covered as a whole if it holds the
 * word without showing it.
 */
export async function findOnPage(page: PDFPageProxy, ops: Operators, finders: TextFinder[]): Promise<Area[][][]> {
  const viewport = page.getViewport({ scale: 1 });
  const text = joinItems(await pageTextItems(page), viewport.transform);
  // A pop-up window only repeats the note it belongs to.
  const annotations = ((await page.getAnnotations({ intent: 'any' })) as Annotation[]).filter(({ subtype }) => subtype !== 'Popup');

  const needsGlyphs = finders.some((find) => find(text.text).length > 0) || annotations.some(({ hasAppearance }) => hasAppearance);
  const glyphs = needsGlyphs ? await pageGlyphs(page, ops) : [];
  const drawn = glyphs.filter(({ annotationId }) => annotationId === undefined).map(drawnLetters);
  const notes = annotations.map((a) => {
    const [x0, y0] = viewport.convertToViewportPoint(a.rect[0], a.rect[1]) as [number, number];
    const [x1, y1] = viewport.convertToViewportPoint(a.rect[2], a.rect[3]) as [number, number];
    const own = glyphs.filter(({ annotationId }) => annotationId === a.id);
    return {
      shown: joinItems(own, DISPLAY_SPACE),
      letters: own.map(drawnLetters),
      hidden: annotationTexts(a),
      area: { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) },
    };
  });

  return finders.map((find) => [
    ...find(text.text).map((match) => matchAreas(text, match, drawn)),
    ...notes.flatMap((note) => {
      const matches = find(note.shown.text).map((match) => matchAreas(note.shown, match, note.letters));
      return matches.length === 0 && note.hidden.some((value) => find(value).length > 0) ? [[note.area]] : matches;
    }),
  ]);
}
