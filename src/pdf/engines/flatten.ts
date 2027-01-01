/**
 * Makes fields, stamps and notes part of their page. Viewers draw them above
 * everything on the page, so whatever is added to it would be hidden by them.
 * They keep the look they have, but nobody can fill them in or move them any more.
 */
import { BlendMode, PDFDict, PDFName, PDFRef, PDFStream, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { AnswerPainter } from '../forms/appearance';
import { FormReader, PageWidget, inherited, lineOf, textOf } from '../forms/fields';
import type { BundledFonts } from '../text/bundledFonts';
import type { FontStore } from '../text/content';
import { ContentReader, NameToken } from '../text/lexer';
import { asName, asNumber, getArray, getDict, getName, getNumber, getNumbers, getStream, lookup, name, streamBytes } from '../text/pdfObjects';
import type { Area } from './annotations';
import { applyMatrix, displayToUserMatrix, getPageGeometry, type Matrix } from './geometry';
import { NOTICEABLE, coverage, overlap, type Shape } from './layers';
import { invertMatrix, multiplyMatrix } from '../matrix';
import { markupLook } from './markupLook';
import { pruneDocument } from './prune';

/** Something that has to be seen above the fields and notes of a page. */
export interface Layer {
  shape: Shape;
  /** Nothing below it can be seen. */
  isOpaque: boolean;
}

/** Kinds that are a drawing. Others are files, links, sounds and the like, or notes that are read in a window of their own. */
const DRAWINGS = new Set(['Widget', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Redact']);
/** /F: hidden, or not shown on screens. */
const UNSEEN = 2 | 32;
/** /F: also on paper. */
const PRINTED = 4;
/** /F: upright, however the page is turned. */
const UPRIGHT = 16;
/** /Ff of a button that does something instead of being on or off. */
const PUSHED = 1 << 16;
/** /Ff of a text with several lines. */
const MULTILINE = 1 << 12;
const FILLS = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'sh', 'EI']);
const DRAWS = new Set(['S', 's', 'Tj', 'TJ', "'", '"']);
/** What buttons do with the form, or with the app that shows it. */
const FORM_ACTIONS = new Set(['JavaScript', 'ResetForm', 'SubmitForm', 'ImportData', 'Hide', 'Named']);
/** Ways to mix with what is below that come to the same on a page and on top of it. */
const MIXES = new Set(['Normal', 'Compatible', 'Multiply', 'Darken']);
/** Forms in forms. */
const DEEPEST = 8;

interface Item {
  index: number;
  annotation: PDFDict;
  kind: string;
  /** Set for fields that can be filled in. */
  widget: PageWidget | undefined;
  /** How it is turned around its upper left corner. */
  turn: Matrix;
  area: Area;
}

interface Look {
  /** What is drawn, if anything is. */
  drawing: PDFStream | undefined;
  object: PDFObject | undefined;
  /** Where it is drawn, if that is not the place of the annotation. */
  rect?: readonly number[];
  /** Whether anything can be seen of it, and whether that hides what is below. */
  isEmpty: boolean;
  hasAreas: boolean;
  /** It would look different on the page itself. */
  isSpecial?: boolean;
}

const NOTHING: Look = { drawing: undefined, object: undefined, isEmpty: true, hasAreas: false };

/** Something that becomes part of its page. */
interface Chosen {
  item: Item;
  look: Look;
  isCovered: boolean;
}

export class Flattener {
  private readonly reader: FormReader;
  private readonly painter: AnswerPainter;
  private readonly removed: PDFRef[] = [];
  private nothing: PDFRef | undefined;

  constructor(
    private readonly doc: PDFDocument,
    fonts: FontStore,
    bundled: BundledFonts,
    /** Everything becomes part of its page, and there is no form any more. */
    private readonly isFinal = false,
  ) {
    this.reader = new FormReader(doc, fonts);
    this.painter = new AnswerPainter(doc, this.reader, bundled);
  }

  /** Puts what would hide a part of `layers` below them, before they are drawn. */
  async settle(index: number, layers: readonly Layer[]): Promise<void> {
    const above = [...layers];
    const chosen: Chosen[] = [];
    for (const item of this.items(index).reverse()) {
      const touching = above.filter(({ shape }) => overlap(shape, item.area) >= NOTICEABLE);
      if (!touching.length && !this.isFinal) continue;
      const look = await this.look(item);
      const isCovered = touching.some((layer) => layers.includes(layer) && (isOpenForSignature(item.annotation) || (layer.isOpaque && coverage(layer.shape, item.area) > 0.5)));
      // Nobody can use what is left of a form. Other things stay if only some apps know how to draw them.
      const isDone = this.isFinal && (item.kind === 'Widget' || (look.drawing !== undefined && !look.isSpecial));
      const isInTheWay = isCovered || touching.some((layer) => look.hasAreas || (layer.isOpaque && !look.isEmpty));
      if (!isInTheWay && !isDone) continue;
      chosen.unshift({ item, look, isCovered });
      // What was below it has to stay there.
      above.push({ shape: { areas: [item.area] }, isOpaque: look.hasAreas });
    }
    this.flatten(index, chosen);
  }

  /** Takes what became part of a page out of the form, and out of everything else that refers to it. */
  finish(): void {
    if (this.isFinal) this.dropForm();
    if (this.removed.length) pruneDocument(this.doc, { removedAnnots: this.removed });
  }

  /** What is left of a form when everything that can be seen of it is part of a page: hidden fields and scripts. */
  private dropForm(): void {
    const { catalog } = this.doc;
    for (const { node } of this.doc.getPages()) this.take(node, (_, annotation) => annotation instanceof PDFDict && getName(annotation, 'Subtype') === 'Widget');
    catalog.delete(name('AcroForm'));
    catalog.delete(name('AA'));
    getDict(catalog, 'Names')?.delete(name('JavaScript'));
    if (getName(getDict(catalog, 'OpenAction'), 'S') === 'JavaScript') catalog.delete(name('OpenAction'));
  }

  private take(page: PDFDict, isTaken: (entry: PDFObject, annotation: PDFObject | undefined) => boolean): void {
    const all = getArray(page, 'Annots')?.asArray() ?? [];
    const gone = all.filter((entry) => isTaken(entry, this.doc.context.lookup(entry)));
    if (!gone.length) return;
    page.set(name('Annots'), this.doc.context.obj(all.filter((entry) => !gone.includes(entry))));
    for (const entry of gone) if (entry instanceof PDFRef) this.removed.push(entry);
  }

  /** What can be seen on a page, from bottom to top. */
  private items(index: number): Item[] {
    const page = this.doc.getPage(index);
    const geometry = getPageGeometry(page);
    const toDisplay = invertMatrix(displayToUserMatrix(geometry))!;
    const list = getArray(page.node, 'Annots');
    const items = Array.from({ length: list?.size() ?? 0 }, (_, i) => i).flatMap((i): Item[] => {
      const annotation = this.doc.context.lookup(list!.get(i));
      if (!(annotation instanceof PDFDict)) return [];
      const [flags, kind, rect] = [getNumber(annotation, 'F') ?? 0, getName(annotation, 'Subtype') ?? '', rectOf(annotation)];
      if (!rect || flags & UNSEEN || (!DRAWINGS.has(kind) && kind !== 'Text')) return [];
      const [left, bottom, right, top] = rect;
      const turn = flags & UPRIGHT ? turnAround(left, top, geometry.rotation) : IDENTITY;
      const [[x0, y0], [x1, y1]] = [[left, bottom] as const, [right, top] as const].map(([x, y]) => applyMatrix(toDisplay, ...applyMatrix(turn, x, y))) as [[number, number], [number, number]];
      const area = { x: Math.min(x0, x1), y: geometry.height - Math.max(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
      return [{ index: i, annotation, kind, widget: PageWidget.read(annotation, `#${index}/${i}`), turn, area }];
    });
    // Viewers draw all fields at the end.
    return [...items.filter(({ kind }) => kind !== 'Widget'), ...items.filter(({ kind }) => kind === 'Widget')];
  }

  private async look({ annotation, kind, widget }: Item): Promise<Look> {
    // The window of a comment is what matters, not its icon.
    if (kind === 'Text' || (this.isFinal && isOnlyForScreens(annotation))) return NOTHING;
    const stored = this.drawn(getDict(annotation, 'AP'), annotation.get(name('AS')));
    if (widget) return this.answer(widget, stored);
    // PDF.js knows that such a drawing hides the words below it, and does not use it either.
    const isUsable = stored.drawing && (kind !== 'Highlight' || getDict(getDict(stored.drawing.dict, 'Resources'), 'ExtGState'));
    return isUsable ? stored : ((kind === 'FreeText' ? await this.typed(annotation) : this.marked(annotation)) ?? stored);
  }

  private drawn(drawings: PDFDict | undefined, state: PDFObject | undefined): Look {
    const normal = lookup(drawings, 'N');
    const object = normal instanceof PDFDict ? state instanceof PDFName && normal.get(state) : drawings?.get(name('N'));
    const drawing = object ? this.doc.context.lookup(object) : undefined;
    if (!object || !(drawing instanceof PDFStream)) return NOTHING;
    const states = getDict(getDict(drawing.dict, 'Resources'), 'ExtGState');
    const isSpecial = states?.keys().some((key) => !MIXES.has(getName(getDict(states, key.decodeText()), 'BM') ?? 'Normal'));
    return { drawing, object, ...this.seen(drawing), isSpecial };
  }

  /** What viewers show in a field. Forms can leave it to them to draw that. */
  private async answer(widget: PageWidget, stored: Look): Promise<Look> {
    if (!widget.hasRoom || (stored.drawing && !this.reader.isRedrawn && !this.reader.isLeftToViewers(widget))) return stored;
    const missing = this.painter.missing.size;
    const { AP, AS } = await this.painter.draw(widget, widget.value, this.reader.isRedrawn);
    return this.painter.missing.size === missing ? this.drawn(AP instanceof PDFDict ? AP : getDict(widget.dict, 'AP'), AS) : stored;
  }

  /** A text on the page that has no drawing is written like the answer to a field. */
  private async typed(annotation: PDFDict): Promise<Look | undefined> {
    const words = lookup(annotation, 'Contents');
    if (!textOf(words)?.trim()) return undefined;
    const field = annotation.clone(this.doc.context);
    for (const key of ['AP', 'Parent', 'T', 'AA']) field.delete(name(key));
    for (const [key, value] of Object.entries({ Subtype: 'Widget', FT: 'Tx', Ff: MULTILINE, V: words, MK: { BG: lookup(annotation, 'C') ?? [] } })) field.set(name(key), this.doc.context.obj(value as never));
    const widget = PageWidget.read(field, '');
    const look = widget && (await this.answer(widget, NOTHING));
    const opacity = getNumber(annotation, 'CA') ?? 1;
    if (!look?.drawing || !look.object || opacity >= 1) return look;
    return opacity > 0 ? this.mixed('/G gs /X Do', look.drawing.dict.lookup(name('BBox'))!, { CA: opacity, ca: opacity }, { XObject: { X: look.object } }) : undefined;
  }

  /** A marking or a shape that has no drawing. */
  private marked(annotation: PDFDict): Look | undefined {
    const look = markupLook(annotation);
    if (!look) return undefined;
    const state = { CA: look.opacity, ca: look.opacity, ...(look.isMarker && { BM: BlendMode.Multiply }) };
    return { ...this.mixed(`/G gs ${look.content}`, this.doc.context.obj(look.box), state), rect: look.box };
  }

  /** A new drawing that says how it mixes with what is below (G). */
  private mixed(content: string, BBox: PDFObject, G: Record<string, string | number>, resources: Record<string, Record<string, PDFObject>> = {}): Look {
    const { context } = this.doc;
    const drawing = context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox, Resources: { ...resources, ExtGState: { G } } });
    return { drawing, object: context.register(drawing), ...this.seen(drawing) };
  }

  private seen(drawing: PDFStream, depth = 0): Pick<Look, 'isEmpty' | 'hasAreas'> {
    const seen = { isEmpty: true, hasAreas: false };
    const bytes = streamBytes(drawing);
    if (!bytes || depth > DEEPEST) return seen;
    const objects = getDict(getDict(drawing.dict, 'Resources'), 'XObject');
    const reader = new ContentReader(bytes);
    for (let op = reader.next(); op; op = reader.next()) {
      const [used] = op.args;
      const inner = op.op === 'Do' && used instanceof NameToken ? getStream(objects, used.name) : undefined;
      const part = inner && getName(inner.dict, 'Subtype') === 'Form' ? this.seen(inner, depth + 1) : undefined;
      if (part ? part.hasAreas : FILLS.has(op.op) || inner) seen.hasAreas = true;
      if (seen.hasAreas || DRAWS.has(op.op) || (part && !part.isEmpty)) seen.isEmpty = false;
    }
    return seen;
  }

  private flatten(index: number, chosen: readonly Chosen[]): void {
    if (!chosen.length) return;
    const page = this.doc.getPage(index);
    const { context } = this.doc;
    const list = getArray(page.node, 'Annots')!;
    const gone = new Set<PDFObject>();
    for (const { item, look, isCovered } of chosen) {
      this.draw(page, item, look);
      const link = item.kind === 'Widget' && !isCovered && linkIn(item.annotation);
      if (link) page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: item.annotation.get(name('Rect'))!, Border: [0, 0, 0], F: PRINTED, A: link })));
      const entry = list.get(item.index);
      if (this.hasComment(list.asArray(), entry, item)) item.annotation.set(name('AP'), context.obj({ N: this.empty() }));
      else gone.add(entry);
    }
    const isWindow = (annotation: PDFObject | undefined): boolean => annotation instanceof PDFDict && getName(annotation, 'Subtype') === 'Popup' && gone.has(annotation.get(name('Parent'))!);
    this.take(page.node, (entry, annotation) => gone.has(entry) || isWindow(annotation));
    // A second version of the form, which knows nothing about this.
    if (chosen.some(({ item }) => item.kind === 'Widget')) getDict(this.doc.catalog, 'AcroForm')?.delete(name('XFA'));
  }

  /** Whether someone wrote something about a drawing. That stays, even if the drawing itself is now part of the page. */
  private hasComment(all: readonly PDFObject[], entry: PDFObject, { annotation, kind }: Item): boolean {
    if (kind === 'Widget' || kind === 'Text') return false;
    if (kind !== 'FreeText' && textOf(lookup(annotation, 'Contents'))?.trim()) return true;
    return all.some((other) => {
      const reply = this.doc.context.lookup(other);
      return reply instanceof PDFDict && entry instanceof PDFRef && reply.get(name('IRT')) === entry;
    });
  }

  private draw(page: PDFPage, { annotation, turn }: Item, { drawing, object, rect = rectOf(annotation) }: Look): void {
    const box = getNumbers(drawing?.dict, 'BBox', 4);
    if (!drawing || !object || !box || !rect) return;
    const { context } = this.doc;
    const { dict } = drawing;
    // What every viewer knows about a drawing of a field has to be said for one on a page.
    dict.set(name('Subtype'), name('Form'));
    const fonts = lookup(getDict(this.doc.catalog, 'AcroForm'), 'DR');
    if (!dict.has(name('Resources')) && fonts) dict.set(name('Resources'), fonts);
    const matrix = (getNumbers(dict, 'Matrix', 6) ?? [1, 0, 0, 1, 0, 0]) as Matrix;
    const corners = [[box[0]!, box[1]!], [box[2]!, box[1]!], [box[0]!, box[3]!], [box[2]!, box[3]!]].map(([x, y]) => applyMatrix(matrix, x!, y!));
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    const [left, bottom, width, height] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    if (!width || !height) return;
    const [sx, sy] = [(rect[2]! - rect[0]!) / width, (rect[3]! - rect[1]!) / height];
    const place = multiplyMatrix([sx, 0, 0, sy, rect[0]! - left * sx, rect[1]! - bottom * sy], turn);
    const shown = page.node.newXObject('UL', object instanceof PDFRef ? object : context.register(drawing));
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...place), drawObject(shown), popGraphicsState());
  }

  /** A drawing without anything in it. (PDF.js draws highlights itself unless theirs says something about blending.) */
  private empty(): PDFRef {
    const { context } = this.doc;
    this.nothing ??= context.register(context.stream('', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 1, 1], Resources: { ExtGState: {} } }));
    return this.nothing;
  }
}

/** Left, bottom, right and top. */
function rectOf(annotation: PDFDict): [number, number, number, number] | undefined {
  const rect = getNumbers(annotation, 'Rect', 4);
  return rect && [Math.min(rect[0]!, rect[2]!), Math.min(rect[1]!, rect[3]!), Math.max(rect[0]!, rect[2]!), Math.max(rect[1]!, rect[3]!)];
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Turns things around a point, against the turn of their page. */
function turnAround(x: number, y: number, degrees: number): Matrix {
  const [cos, sin] = ({ 90: [0, 1], 180: [-1, 0], 270: [0, -1] } as Record<number, [number, number]>)[degrees] ?? [1, 0];
  return [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos];
}

/** Buttons like "Print" and "Reset" that are not printed themselves. They do nothing without the form. */
function isOnlyForScreens(annotation: PDFDict): boolean {
  const line = lineOf(annotation);
  if (getName(annotation, 'Subtype') !== 'Widget' || asName(inherited(line, 'FT')) !== 'Btn') return false;
  const isButton = ((asNumber(inherited(line, 'Ff')) ?? 0) & PUSHED) !== 0;
  return isButton && ((getNumber(annotation, 'F') ?? 0) & PRINTED) === 0 && (annotation.has(name('A')) || inherited(line, 'AA') !== undefined) && !linkIn(annotation);
}

/** Where a button leads to, if it does that without the form. */
function linkIn(annotation: PDFDict): PDFObject | undefined {
  const kind = getName(getDict(annotation, 'A'), 'S');
  return kind !== undefined && !FORM_ACTIONS.has(kind) ? annotation.get(name('A')) : undefined;
}

/** Viewers mark such a field, and ask for a signature. */
function isOpenForSignature(annotation: PDFDict): boolean {
  const line = lineOf(annotation);
  return getName(annotation, 'Subtype') === 'Widget' && asName(inherited(line, 'FT')) === 'Sig' && inherited(line, 'V') === undefined;
}
