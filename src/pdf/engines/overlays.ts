/** What viewers draw above a page: the fields of its form, and the stamps, notes and markings of other apps. */
import { PDFDict, type PDFDocument } from '@cantoo/pdf-lib';
import { FLAG, UNSEEN, inherited, lineOf, textOf, type FormReader } from '../forms/fields';
import type { DocumentForm, SignaturePlace } from '../forms/model';
import { invertMatrix } from '../matrix';
import { asName, asNumber, getArray, getName, getNumber, getNumbers } from '../text/pdfObjects';
import type { Area } from './annotations';
import { applyMatrix, displayToUserMatrix, getPageGeometry, type Matrix } from './geometry';

/** Kinds that are a drawing. Others are files, links, sounds and the like, or notes that are read in a window of their own. */
const DRAWINGS = new Set(['Widget', 'FreeText', 'Line', 'Square', 'Circle', 'Polygon', 'PolyLine', 'Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Stamp', 'Caret', 'Ink', 'Redact']);
/** /F: upright, however the page is turned. */
export const UPRIGHT = 16;

export interface Overlay {
  /** Its place in the list of the page. */
  index: number;
  annotation: PDFDict;
  kind: string;
  /** How it is turned around its upper left corner. */
  turn: Matrix;
  /** On the displayed page. */
  area: Area;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** Left, bottom, right and top. */
export function rectOf(annotation: PDFDict): [number, number, number, number] | undefined {
  const rect = getNumbers(annotation, 'Rect', 4);
  return rect && [Math.min(rect[0]!, rect[2]!), Math.min(rect[1]!, rect[3]!), Math.max(rect[0]!, rect[2]!), Math.max(rect[1]!, rect[3]!)];
}

/** What puts a drawing into the rectangle of its annotation, after its own matrix. Undefined if it cannot be seen. */
export function fitDrawing(drawing: PDFDict, rect: readonly number[]): Matrix | undefined {
  const box = getNumbers(drawing, 'BBox', 4);
  if (!box) return undefined;
  const matrix = (getNumbers(drawing, 'Matrix', 6) ?? IDENTITY) as Matrix;
  const corners = [[box[0]!, box[1]!], [box[2]!, box[1]!], [box[0]!, box[3]!], [box[2]!, box[3]!]].map(([x, y]) => applyMatrix(matrix, x!, y!));
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const [left, bottom, width, height] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  if (!width || !height) return undefined;
  const [sx, sy] = [(rect[2]! - rect[0]!) / width, (rect[3]! - rect[1]!) / height];
  return [sx, 0, 0, sy, rect[0]! - left * sx, rect[1]! - bottom * sy];
}

/** Turns things around a point, against the turn of their page. */
function turnAround(x: number, y: number, degrees: number): Matrix {
  const [cos, sin] = ({ 90: [0, 1], 180: [-1, 0], 270: [0, -1] } as Record<number, [number, number]>)[degrees] ?? [1, 0];
  return [cos, sin, -sin, cos, x - x * cos + y * sin, y - x * sin - y * cos];
}

/** What keeps something with the given corners upright on a page: a turn around its upper left corner. */
export const uprightTurn = ([left, , , top]: readonly [number, number, number, number], rotation: number): Matrix => turnAround(left, top, rotation);

/** Everything that can be seen above a page, from bottom to top. */
export function overlaysOf(doc: PDFDocument, page: number): Overlay[] {
  const leaf = doc.getPage(page);
  const list = getArray(leaf.node, 'Annots');
  if (!list?.size()) return [];
  const geometry = getPageGeometry(leaf);
  const toDisplay = invertMatrix(displayToUserMatrix(geometry))!;
  const overlays = Array.from({ length: list.size() }, (_, i) => i).flatMap((index): Overlay[] => {
    const annotation = doc.context.lookup(list.get(index));
    if (!(annotation instanceof PDFDict)) return [];
    const [flags, kind, rect] = [getNumber(annotation, 'F') ?? 0, getName(annotation, 'Subtype') ?? '', rectOf(annotation)];
    if (!rect || flags & UNSEEN || (!DRAWINGS.has(kind) && kind !== 'Text')) return [];
    const [left, bottom, right, top] = rect;
    const turn = flags & UPRIGHT ? uprightTurn(rect, geometry.rotation) : IDENTITY;
    const [[x0, y0], [x1, y1]] = [[left, bottom] as const, [right, top] as const].map(([x, y]) => applyMatrix(toDisplay, ...applyMatrix(turn, x, y))) as [[number, number], [number, number]];
    return [{ index, annotation, kind, turn, area: { x: Math.min(x0, x1), y: geometry.height - Math.max(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) } }];
  });
  // Viewers draw all fields at the end.
  return [...overlays.filter(({ kind }) => kind !== 'Widget'), ...overlays.filter(({ kind }) => kind === 'Widget')];
}

/** Viewers mark such a field, and ask for a signature. */
export function isOpenForSignature(annotation: PDFDict): boolean {
  const line = lineOf(annotation);
  return getName(annotation, 'Subtype') === 'Widget' && asName(inherited(line, 'FT')) === 'Sig' && inherited(line, 'V') === undefined;
}

/** Places whose tops are this close to each other are read from left to right. */
const ROW = 10;
/** Smaller places cannot be seen. */
const SMALLEST = 1;

function signaturePlace(page: number, { annotation, area }: Overlay): SignaturePlace | undefined {
  const line = lineOf(annotation);
  const isLocked = ((asNumber(inherited(line, 'Ff')) ?? 0) & FLAG.readOnly) !== 0;
  if (!isOpenForSignature(annotation) || isLocked || Math.min(area.w, area.h) < SMALLEST) return undefined;
  const label = textOf(inherited(line, 'TU'))?.trim();
  return { page, area, ...(label && { label }) };
}

/** What the editor has to know about the form and the notes before it shows any page. */
export function readDocumentForm(doc: PDFDocument, form: FormReader): DocumentForm {
  const overlays = doc.getPages().map((_, page) => overlaysOf(doc, page));
  const row = ({ area }: SignaturePlace): number => Math.round(area.y / ROW);
  return {
    calculations: form.calculations(),
    signatures: overlays.flatMap((own, page) => own.flatMap((overlay) => signaturePlace(page, overlay) ?? []).sort((a, b) => row(a) - row(b) || a.area.x - b.area.x)),
    hasFields: overlays.some((own) => own.some(({ kind }) => kind === 'Widget')),
    hasNotes: overlays.some((own) => own.some(({ kind }) => kind !== 'Widget' && kind !== 'Text')),
  };
}
