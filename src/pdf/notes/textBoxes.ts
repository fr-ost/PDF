/**
 * Text boxes that were typed in other apps. They lie above the page and have a
 * drawing of their own, which is read and changed like a small page, so that
 * their text can be edited like any other.
 */
import { PDFHexString, PDFStream, PDFString, type PDFDict, type PDFDocument, type PDFRef } from '@cantoo/pdf-lib';
import { getPageGeometry, type Box } from '../engines/geometry';
import { UPRIGHT, fitDrawing, rectOf } from '../engines/overlays';
import { textOf } from '../forms/fields';
import { invertMatrix, multiplyMatrix, transformBox, type Matrix } from '../matrix';
import type { Typeface } from '../text/bundled';
import type { BundledFonts } from '../text/bundledFonts';
import { isUpright, readPageContent, readSheet, type FontStore, type PageContent, type Sheet } from '../text/content';
import { describeBlock } from '../text/describe';
import { layoutTextBox, type TextBlock } from '../text/layout';
import { isSpace } from '../text/lines';
import type { Align, BlockChange, BlockEdit, StyleInfo } from '../text/model';
import { asNumber, getArray, getDict, getNumber, getNumbers, lookup, name, streamBytes } from '../text/pdfObjects';
import { SOFT_HYPHEN, type Placement } from '../text/reflow';
import { SheetRewriter, typefacesOf, type Reshaping } from '../text/rewrite';
import type { MarkedPassage } from '../text/structure';
import { fillOperator } from '../text/typesetting';
import { copyForm } from '../text/units';
import { dropAnnotations, transform } from './change';
import type { Note, NoteReader } from './read';
import { roomFor } from './room';

export interface TextBox {
  note: Note;
  sheet: Required<Sheet>;
  content: PageContent;
  block: TextBlock;
}

/** What is written on a page, and above it. */
export interface PageTexts {
  content: PageContent;
  boxes: TextBox[];
  /** The fonts of all of them, in the order they appear. */
  typefaces: Typeface[];
}

export async function readTexts(doc: PDFDocument, page: number, reader: NoteReader, fonts: FontStore): Promise<PageTexts> {
  const content = await readPageContent(doc, page, fonts);
  const boxes = await readTextBoxes(doc, page, reader, fonts);
  return { content, boxes, typefaces: typefacesOf([content, ...boxes.map((box) => box.content)]) };
}

// --- Reading ----------------------------------------------------------------------------

/** The text boxes of a page whose text can be changed, from bottom to top. */
async function readTextBoxes(doc: PDFDocument, page: number, reader: NoteReader, fonts: FontStore): Promise<TextBox[]> {
  const { box, rotation } = getPageGeometry(doc.getPage(page));
  const boxes: TextBox[] = [];
  for (const note of reader.page(page)) {
    if (note.info.kind !== 'textBox') continue;
    const { dict } = note.parts[0]!;
    const isTurned = rotation !== 0 && ((getNumber(dict, 'F') ?? 0) & UPRIGHT) !== 0;
    const sheet = isTurned ? undefined : sheetOf(note);
    if (!sheet) continue;
    const content = await readSheet(doc, sheet, fonts);
    const block = content.truncated ? undefined : layoutTextBox(content, { inside: insideOf(note, content, sheet), text: textOf(lookup(dict, 'Contents')), align: alignOf(note) }, box);
    if (block) boxes.push({ note, sheet, content, block: { ...block, id: `${note.info.id}/${block.id}` } });
  }
  return boxes;
}

/** The drawing of a text box. */
function sheetOf({ parts }: Note): Required<Sheet> | undefined {
  const { dict } = parts[0]!;
  const stream = lookup(getDict(dict, 'AP'), 'N');
  const rect = rectOf(dict);
  if (!(stream instanceof PDFStream) || !rect) return undefined;
  const [bytes, fit, box] = [streamBytes(stream), fitDrawing(stream.dict, rect), getNumbers(stream.dict, 'BBox', 4)];
  if (!bytes || !fit || !box) return undefined;
  const matrix = getNumbers(stream.dict, 'Matrix', 6) as Matrix | undefined;
  return {
    bytes, resources: getDict(stream.dict, 'Resources'), ctm: matrix ? multiplyMatrix(matrix, fit) : fit,
    drawing: { stream, box: [Math.min(box[0]!, box[2]!), Math.min(box[1]!, box[3]!), Math.max(box[0]!, box[2]!), Math.max(box[1]!, box[3]!)] },
  };
}

/** The part of a text box that is there for text: without its frame, and the line that leads to something. */
function insideOf({ parts }: Note, { shows }: PageContent, { ctm }: Sheet): Box {
  const { dict } = parts[0]!;
  const rect = rectOf(dict)!;
  const margins = (getNumbers(dict, 'RD', 4) ?? []).map((margin) => Math.max(0, margin));
  const first = shows.flatMap(({ glyphs }) => glyphs).find(({ text }) => text?.trim());
  if (!margins.some(Boolean) || !first) return rect;
  const { x, y } = first;
  // When a tool scales a page, the margins may still be those that belong to the drawing. Text begins within them.
  const scales = [[1, 1], [Math.hypot(ctm[0], ctm[2]), Math.hypot(ctm[1], ctm[3])]] as const;
  const insides = scales.map(([across, up]): Box => [rect[0] + margins[0]! * across, rect[1] + margins[3]! * up, rect[2] - margins[2]! * across, rect[3] - margins[1]! * up]);
  return insides.find((inside) => x > inside[0] - 1 && x < inside[2] + 1 && y > inside[1] - 1 && y < inside[3] + 1) ?? rect;
}

const ALIGNMENTS: readonly Align[] = ['left', 'center', 'right'];

function alignOf({ parts }: Note): Align {
  const { dict } = parts[0]!;
  const stated = /text-align\s*:\s*(left|center|right|justify)/.exec(textOf(lookup(dict, 'DS')) ?? '')?.[1];
  return (stated as Align | undefined) ?? ALIGNMENTS[getNumber(dict, 'Q') ?? 0] ?? 'left';
}

// --- Changing ---------------------------------------------------------------------------

/** The corners of a frame keep their shape up to this size, in points. */
const CORNER = 12;

/** Changes the text boxes of a page. `gone` is not there any more, and may still be mentioned somewhere. */
export async function changeTextBoxes(
  doc: PDFDocument,
  page: number,
  { boxes, typefaces }: PageTexts,
  changes: readonly BlockChange[],
  fonts: FontStore,
  bundled: BundledFonts,
): Promise<{ gone: PDFRef[]; passages: MarkedPassage[] }> {
  const byId = new Map(changes.map((change) => [change.id, change]));
  const gone = new Set<PDFDict>();
  const passages: MarkedPassage[] = [];
  for (const box of boxes) {
    const change = byId.get(box.block.id);
    if (!change) continue;
    const all = [...box.note.parts, ...box.note.others];
    if (change.deleted && !change.isLifted) {
      for (const { dict } of all) gone.add(dict);
      continue;
    }
    const { edit } = change;
    if (edit || change.isLifted) {
      const rewriter = new SheetRewriter(doc, box.content, getPageGeometry(doc.getPage(page)).box, fonts, bundled, typefaces);
      await rewriter.changeBlock(box.block, { ...change, dx: 0, dy: 0 }, (placement) => edit && makeRoom(box, rewriter, edit, placement));
      redraw(box, rewriter);
      if (edit) restate(box, edit);
      passages.push(...rewriter.changedPassages(box.sheet.drawing.stream.dict));
    }
    // Everything above moves as a whole, so its drawing stays as it is.
    if (change.dx || change.dy) for (const { dict } of all) transform(dict, [1, 0, 0, 1, change.dx ?? 0, change.dy ?? 0]);
  }
  return { gone: dropAnnotations(doc, page, gone), passages };
}

/** Gives a text box its new drawing, which fits into its rectangle without a change of scale. */
function redraw({ note, sheet }: TextBox, rewriter: SheetRewriter): void {
  const { dict } = note.parts[0]!;
  const { context } = dict;
  const { stream, box: old } = sheet.drawing;
  const before = rectOf(dict)!;
  let box = transformBox(before, invertMatrix(sheet.ctm)!);
  if (!isUpright(sheet.ctm)) {
    // The edges of a slanted drawing do not run along those of its rectangle, which has to be around all of it.
    box = [Math.min(box[0], old[0]), Math.min(box[1], old[1]), Math.max(box[2], old[2]), Math.max(box[3], old[3])];
    const rect = transformBox(box, sheet.ctm).map(round);
    dict.set(name('Rect'), context.obj(rect));
    const grown = [before[0] - rect[0]!, rect[3]! - before[3], rect[2]! - before[2], before[1] - rect[1]!];
    const margins = getNumbers(dict, 'RD', 4);
    if (margins) dict.set(name('RD'), context.obj(margins.map((margin, i) => round(margin + grown[i]!))));
  }
  const { bytes, resources } = rewriter.finish() ?? { bytes: sheet.bytes };
  dict.set(name('AP'), context.obj({ N: copyForm(stream, { bytes, resources, box }, context) }));
}

const round = (value: number): number => Math.round(value * 1000) / 1000 || 0;

/** Moves the edges of a text box, with its frame, to where its text needs them. */
function makeRoom({ note, block }: TextBox, rewriter: SheetRewriter, edit: BlockEdit, placement: Placement): void {
  const { dict } = note.parts[0]!;
  const inside = block.box!;
  const outside = roomFor(describeBlock(block), inside, edit, placement);
  if (outside.every((edge, i) => Math.abs(edge - inside[i]!) < 0.01)) return;

  const rect = rectOf(dict)!;
  const margins = rect.map((edge, i) => Math.abs(edge - inside[i]!));
  const frame = margins.map((margin, i) => Math.min(margin, margins[(i + 2) % 4]!));
  const reshaping = stretching(inside, outside, [frame[0]! + 1, frame[1]! + 1]);
  rewriter.reshape(block, reshaping);
  const pointer = getArray(dict, 'CL');
  if (pointer) {
    const points = pointer.asArray().map((_, i) => asNumber(pointer.lookup(i)) ?? 0);
    dict.set(name('CL'), dict.context.obj(points.map((value, i) => round(i % 2 ? reshaping.point(points[i - 1]!, value)[1] : reshaping.point(value, points[i + 1] ?? 0)[0]))));
  }
  const stated = getNumbers(dict, 'RD', 4);
  const after = rect.map((edge, i) => {
    // On the side where a line leads to something else, the margin is wider than the frame. The line stays as long as it is.
    if (margins[i]! <= frame[i]! + 1) return round(edge + outside[i]! - inside[i]!);
    const far = i < 2 ? Math.min(edge, outside[i]! - frame[i]!) : Math.max(edge, outside[i]! + frame[i]!);
    if (stated) stated[(4 - i) % 4]! *= Math.abs(far - outside[i]!) / margins[i]!;
    return round(far);
  });
  dict.set(name('Rect'), dict.context.obj(after));
  if (stated) dict.set(name('RD'), dict.context.obj(stated.map(round)));
}

/** Where things go when the edges of a box move. What is near an edge goes with it, and what is further away than `reach` stays. */
function stretching(before: Box, after: Box, reach: readonly [across: number, up: number]): Reshaping {
  const along = (axis: 0 | 1) => {
    const [a0, a1, b0, b1] = [before[axis], before[axis + 2]!, after[axis], after[axis + 2]!];
    const corner = Math.min(CORNER, 0.3 * (a1 - a0), 0.3 * (b1 - b0));
    const scale = (b1 - b0 - 2 * corner) / (a1 - a0 - 2 * corner);
    const move = (v: number): number => (v <= a0 + corner ? v + b0 - a0 : v >= a1 - corner ? v + b1 - a1 : b0 + corner + (v - a0 - corner) * scale);
    // What could be seen has to stay in sight. Only an edge that goes with the frame may move inwards.
    const isNear = (v: number, edge: number): boolean => v > edge - Math.max(corner, reach[axis]) && v < edge + Math.max(corner, reach[axis]);
    const low = (v: number): number => (b0 > a0 && isNear(v, a0) ? move(v) : Math.min(v, move(v)));
    const high = (v: number): number => (b1 < a1 && isNear(v, a1) ? move(v) : Math.max(v, move(v)));
    return { move, low, high, isOwn: (v: number): boolean => v > a0 - reach[axis] && v < a1 + reach[axis] };
  };
  const [across, up] = [along(0), along(1)];
  return {
    point: (x, y) => (across.isOwn(x) && up.isOwn(y) ? [across.move(x), up.move(y)] : [x, y]),
    window: ([x0, y0, x1, y1]) => [across.low(x0), up.low(y0), across.high(x1), up.high(y1)],
  };
}

/** Tells other apps what a text box says now, and how it looks as far as the file states it. */
function restate({ note, block }: TextBox, edit: BlockEdit): void {
  const { dict } = note.parts[0]!;
  const { chars, styles } = describeBlock(block);
  const [stated, style, look] = ['Contents', 'DS', 'DA'].map((key) => textOf(lookup(dict, key)));
  // Empty lines at the beginning are not part of what can be seen.
  const text = edit.chars.map((char) => char.text).join('').replaceAll(SOFT_HYPHEN, '').replace(/\r\n?|\n/g, '\r');
  dict.set(name('Contents'), PDFHexString.fromText(`${/^[\r\n]*/.exec(stated ?? '')![0]}${text}`));
  // This is the same text again, with its formats.
  dict.delete(name('RC'));

  const main = (of: readonly { text: string; style: number }[], all: readonly StyleInfo[]): StyleInfo => all[(of.find((char) => !isSpace(char)) ?? of[0])?.style ?? 0]!;
  const [before, now] = [main(chars, styles), main(edit.chars, edit.styles)];
  const size = before.size === now.size ? undefined : String(Number(now.size.toFixed(2)));
  const color = before.color === now.color ? undefined : now.color;
  const set = (key: string, value: string): void => dict.set(name(key), PDFString.of(value.replace(/[\\()]/g, '\\$&')));
  if (look !== undefined && (size || color)) {
    const sized = size ? look.replace(/(\/\S+\s+)-?[\d.]+(?=\s+Tf\b)/, `$1${size}`) : look;
    // Next to a style, this is the colour of the frame.
    set('DA', color && style === undefined ? `${sized.replace(/\s*(?:-?[\d.]+\s+){1,4}(?:g|rg|k)\b/, '').trim()} ${fillOperator(color)}` : sized);
  }
  if (style !== undefined && (size || color || edit.align)) {
    const parts = style.split(';').map((part) => part.trim()).filter(Boolean);
    const put = (key: string, value: string): void => {
      const at = parts.findIndex((part) => part.toLowerCase().startsWith(`${key}:`));
      parts.splice(at < 0 ? parts.length : at, 1, `${key}:${value}`);
    };
    if (size) parts.forEach((part, i) => void (/^font(-size)?\s*:/i.test(part) && (parts[i] = part.replace(/[\d.]+(?=\s*pt)/, size))));
    if (color) put('color', color);
    if (edit.align) put('text-align', edit.align);
    set('DS', `${parts.join('; ')} `);
  }
  if (edit.align) dict.set(name('Q'), dict.context.obj(Math.max(0, ALIGNMENTS.indexOf(edit.align))));
}
