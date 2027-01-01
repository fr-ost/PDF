/** Deletes, moves and resizes the notes of a page, and gives its links other addresses. */
import { PDFArray, PDFDict, PDFName, PDFRef, PDFString, type PDFContext, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { linkTarget, type Area } from '../engines/annotations';
import { displayToUserMatrix, getPageGeometry } from '../engines/geometry';
import { rectOf } from '../engines/overlays';
import { applyMatrix, invertMatrix, multiplyMatrix, type Matrix } from '../matrix';
import { asNumber, getArray, getName, getNumbers, lookup, name } from '../text/pdfObjects';
import type { NoteChange } from './model';
import type { Note, NoteReader } from './read';

/** Lists of x and y. */
const POINTS = ['QuadPoints', 'Vertices', 'L', 'CL'];
/** Lists of such lists. */
const LINES = ['InkList', 'Path'];

/** What a link does to open an address. Undefined if that is not one that can be opened. */
export function opening(context: PDFContext, url: string): PDFObject | undefined {
  const target = linkTarget(url);
  return target === undefined ? undefined : context.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(target.replace(/[\\()]/g, '\\$&')) });
}

/**
 * Puts copies in the place of what lies above a page, so that a preview can
 * change them as if they were real. Returns what puts the real ones back,
 * once the page has its own entries again.
 */
export function putStandIns(doc: PDFDocument, page: number): () => void {
  const { node } = doc.getPage(page);
  const real = new Map<PDFRef, PDFDict>();
  const list = getArray(node, 'Annots')?.asArray().map((entry) => {
    const annotation = doc.context.lookup(entry);
    // Fields of a form have other ways.
    if (!(annotation instanceof PDFDict) || getName(annotation, 'Subtype') === 'Widget' || (entry instanceof PDFRef && real.has(entry))) return entry;
    const copy = annotation.clone(doc.context);
    if (!(entry instanceof PDFRef)) return copy;
    real.set(entry, annotation);
    doc.context.assign(entry, copy);
    return entry;
  });
  if (list) node.set(name('Annots'), doc.context.obj(list));
  return () => real.forEach((annotation, ref) => doc.context.assign(ref, annotation));
}

/** Changes what lies above a page. Returns what is not there any more, and may still be mentioned somewhere. */
export function changeNotes(doc: PDFDocument, page: number, reader: NoteReader, changes: readonly NoteChange[]): PDFRef[] {
  if (!changes.length) return [];
  const notes = new Map(reader.page(page).map((note) => [note.info.id, note]));
  const gone = new Set<PDFDict>();
  for (const { id, deleted, area, url } of changes) {
    const note = notes.get(id);
    if (!note) continue;
    if (deleted) for (const { dict } of [...note.parts, ...note.others]) gone.add(dict);
    else {
      if (area) place(doc, page, note, area);
      if (url !== undefined) readdress(note, url);
    }
  }
  return dropAnnotations(doc, page, gone);
}

/** Takes annotations off a page. */
export function dropAnnotations(doc: PDFDocument, page: number, gone: ReadonlySet<PDFDict>): PDFRef[] {
  const { node } = doc.getPage(page);
  const list = getArray(node, 'Annots')?.asArray() ?? [];
  const isGone = (entry: PDFObject): boolean => gone.has(doc.context.lookup(entry) as PDFDict);
  if (gone.size) node.set(name('Annots'), doc.context.obj(list.filter((entry) => !isGone(entry))));
  return list.filter((entry) => entry instanceof PDFRef && isGone(entry)) as PDFRef[];
}

function readdress({ info, parts }: Note, url: string): void {
  const { dict } = parts[0]!;
  const action = info.kind === 'link' ? opening(dict.context, url) : undefined;
  if (!action) return;
  for (const key of ['Dest', 'PA']) dict.delete(name(key));
  dict.set(name('A'), action);
}

/** Puts a note with everything that belongs to it somewhere else. */
function place(doc: PDFDocument, page: number, { info: { box, grip }, parts, others }: Note, area: Area): void {
  if (grip === 'none') return;
  const geometry = getPageGeometry(doc.getPage(page));
  const toUser = displayToUserMatrix(geometry);
  const toDisplay = invertMatrix(toUser)!;
  const grow = (now: number, before: number): number => (grip === 'resize' && before > 0 && now > 0 ? now / before : 1);
  const [sx, sy] = [grow(area.w, box.w), grow(area.h, box.h)];
  /** From the old place to the new one, measured from above. */
  const between = (x: number, y: number): Matrix => multiplyMatrix(multiplyMatrix(toDisplay, [x, 0, 0, y, area.x - box.x * x, geometry.height - area.y - (geometry.height - box.y) * y]), toUser);
  for (const { dict } of parts) transform(dict, between(sx, sy));
  for (const { dict } of others) transform(dict, between(1, 1));
}

/** Applies a matrix to all places that an annotation consists of. Viewers fit its drawing into the new rectangle. */
export function transform(annotation: PDFDict, matrix: Matrix): void {
  const { context } = annotation;
  const round = (value: number): number => Math.round(value * 100) / 100 || 0;
  const moved = (list: PDFObject | undefined): PDFObject | undefined => {
    if (!(list instanceof PDFArray)) return undefined;
    const values = list.asArray().map((_, i) => asNumber(list.lookup(i)) ?? 0);
    return context.obj(values.map((value, i) => round(i % 2 ? applyMatrix(matrix, values[i - 1]!, value)[1] : applyMatrix(matrix, value, values[i + 1] ?? 0)[0])));
  };
  const set = (key: string, value: PDFObject | undefined): void => void (value && annotation.set(PDFName.of(key), value));
  const rect = rectOf(annotation);
  if (rect) {
    const [[x0, y0], [x1, y1]] = [applyMatrix(matrix, rect[0], rect[1]), applyMatrix(matrix, rect[2], rect[3])];
    set('Rect', context.obj([Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map(round)));
  }
  for (const key of POINTS) set(key, moved(lookup(annotation, key)));
  for (const key of LINES) {
    const lines = getArray(annotation, key);
    if (lines) set(key, context.obj(lines.asArray().map((line, i) => moved(lines.lookup(i)) ?? line)));
  }
  // How far the drawing stays away from the edges: left, top, right and bottom.
  const margins = getNumbers(annotation, 'RD', 4);
  if (margins) set('RD', context.obj(margins.map((value, i) => round(value * Math.abs(i % 2 ? matrix[3] : matrix[0])))));
}
