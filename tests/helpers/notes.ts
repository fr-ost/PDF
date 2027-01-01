/** Pages with comments, markings, drawings and links, the way other apps write them. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, type PDFContext, type PDFObject } from '@cantoo/pdf-lib';
import { exportEdits } from '@/pdf/engines/editorExport';
import type { NoteChange, NoteInfo } from '@/pdf/notes/model';
import type { PageChanges, PageText } from '@/pdf/text/model';
import { EditSession } from '@/pdf/text/session';
import { source } from './fixtures';
import { helvetica, rawPdf, type RawPage } from './rawPdf';
import { loadCMap, loadFontFile } from './textEngine';

type Literal = Parameters<PDFContext['obj']>[0];
export type Entries = Record<string, unknown>;

export interface NoteTools {
  context: PDFContext;
  /** An annotation with an object of its own. */
  note: (Subtype: string, Rect: number[], more?: Entries) => PDFRef;
  /** A drawing of the given size. */
  drawing: (content: string, width: number, height: number, more?: Entries) => PDFRef;
}

/** A page with a line of text and what `notes` puts on it. */
export const pageWithNotes = (notes: (tools: NoteTools) => unknown[], page: Partial<RawPage> = {}): Promise<PDFDocument> => pagesWithNotes((tools) => [notes(tools)], page);

export function pagesWithNotes(pages: (tools: NoteTools) => unknown[][], page: Partial<RawPage> = {}): Promise<PDFDocument> {
  return rawPdf((context) => {
    const add = (entries: Entries): PDFRef => context.register(context.obj(entries as Literal) as PDFObject);
    const tools: NoteTools = {
      context,
      note: (Subtype, Rect, more = {}) => add({ Type: 'Annot', Subtype, Rect, F: 4, ...more }),
      drawing: (content, width, height, more = {}) => context.register(context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], ...more } as never)),
    };
    return pages(tools).map((Annots) => ({ content: 'BT /F1 12 Tf 72 700 Td (Some words of the page) Tj ET', resources: { Font: { F1: helvetica(context) } }, ...page, extra: { Annots, ...page.extra } }));
  });
}

/** Left, bottom, right and top of some words, as corners. */
export const quadsOf = (...areas: [number, number, number, number][]): number[] => areas.flatMap(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0]);

/** Adds entries to something in a document. */
export function give(dict: PDFDict, entries: Entries): void {
  for (const [key, value] of (dict.context.obj(entries as Literal) as unknown as PDFDict).entries()) dict.set(key, value);
}

const files = { loadCMap, loadFontFile };
const bytesOf = (doc: PDFDocument): Promise<Uint8Array> => doc.save({ useObjectStreams: false, updateFieldAppearances: false });

export const openSession = async (doc: PDFDocument): Promise<EditSession> => EditSession.open(source(await bytesOf(doc)), files);
export const notesOn = async (doc: PDFDocument, page = 0): Promise<NoteInfo[]> => (await (await openSession(doc)).page(page)).notes;

/** Saves a document with changes, and opens the result like any other file. */
export async function saved(doc: PDFDocument, pages: Record<number, PageChanges>): Promise<PDFDocument & { bytes: Uint8Array }> {
  const bytes = await exportEdits(source(await bytesOf(doc)), { objects: [], assets: {}, pages }, files);
  return Object.assign(await PDFDocument.load(bytes, { updateMetadata: false }), { bytes });
}

export interface Changed {
  /** The page as the editor shows it. */
  shown: PDFDocument;
  /** What the editor is told about its notes. */
  notes: NoteInfo[];
  file: PDFDocument & { bytes: Uint8Array };
}

/** What the changes of `make` lead to. */
export async function changed(doc: PDFDocument, make: (page: PageText) => PageChanges, page = 0): Promise<Changed> {
  const session = await openSession(doc);
  const changes = make(await session.page(page));
  const { bytes, notes } = await session.preview(page, changes);
  return { shown: await PDFDocument.load(bytes, { updateMetadata: false }), notes, file: await saved(doc, { [page]: changes }) };
}

export const withNotes = (doc: PDFDocument, make: (notes: NoteInfo[]) => NoteChange[], page = 0): Promise<Changed> => changed(doc, ({ notes }) => ({ notes: make(notes) }), page);

/** The annotations of a page as they are in the file. */
export const annotationsOf = (doc: PDFDocument, page = 0): PDFDict[] => {
  const list = doc.getPage(page).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  return (list?.asArray() ?? []).map((_, i) => list!.lookup(i, PDFDict));
};
export const kindsOf = (doc: PDFDocument, page = 0): string[] => annotationsOf(doc, page).map((annotation) => annotation.lookup(PDFName.of('Subtype'), PDFName).decodeText());
/** An entry as text, with the spaces as people write them. */
export const entryOf = (annotation: PDFDict, key: string): string | undefined => {
  const value = annotation.get(PDFName.of(key));
  const object = value instanceof PDFRef ? annotation.context.lookup(value) : value;
  return object && String(object).replace(/\s+/g, ' ');
};
