/** Files with bookmarks, and what another reader finds in them. */
import { PDFDict, PDFDocument, PDFHexString, PDFName, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { savePdf } from '@/pdf/engines/load';
import { openWithPdfjs } from './pdfjs';

const N = (key: string): PDFName => PDFName.of(key);

/** A bookmark: what it says, the page it leads to, those below it, and other entries. */
export type Mark = [title: string, page: number | undefined, below?: Mark[], other?: Record<string, unknown>];

/** A file with blank pages and these bookmarks. */
export async function fileWith(pageCount: number, marks: Mark[], change?: (doc: PDFDocument, items: Map<string, PDFRef>) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i++) doc.addPage([200, 300]);
  const { context } = doc;
  const items = new Map<string, PDFRef>();
  const list = (marks: Mark[], parent: PDFRef): Record<string, PDFObject> => {
    const refs = marks.map(() => context.nextRef());
    marks.forEach(([title, page, below = [], other = {}], i) => {
      const dict = context.obj({
        Title: PDFHexString.fromText(title), Parent: parent,
        ...(page !== undefined && { Dest: [doc.getPage(page).ref, 'XYZ', 20, 250, 0] }),
        ...(i > 0 && { Prev: refs[i - 1]! }), ...(refs[i + 1] && { Next: refs[i + 1]! }),
        ...(below.length && { Count: below.length }), ...other,
      } as never) as unknown as PDFDict;
      for (const [key, value] of Object.entries(list(below, refs[i]!))) dict.set(N(key), value);
      context.assign(refs[i]!, dict);
      items.set(title, refs[i]!);
    });
    return refs.length ? { First: refs[0]!, Last: refs.at(-1)! } : {};
  };
  if (marks.length) {
    const root = context.nextRef();
    context.assign(root, context.obj({ Type: 'Outlines', Count: marks.length, ...list(marks, root) }));
    doc.catalog.set(N('Outlines'), root);
  }
  change?.(doc, items);
  return savePdf(doc);
}

export type Found = [title: string, page: number | string | null, below?: Found[]];
export interface OutlineItem { title: string; dest: unknown; url: string | null; bold: boolean; color: Uint8ClampedArray; count?: number; items: OutlineItem[] }

export const outline = async (bytes: Uint8Array): Promise<OutlineItem[]> => ((await (await openWithPdfjs(bytes)).getOutline()) ?? []) as unknown as OutlineItem[];
/** The bookmarks as another reader finds them. */
export async function marksIn(bytes: Uint8Array): Promise<Found[]> {
  const doc = await openWithPdfjs(bytes);
  const read = async (items: OutlineItem[]): Promise<Found[]> =>
    Promise.all(
      items.map(async ({ title, dest, url, items: below }): Promise<Found> => {
        const to = dest ? await doc.getPageIndex((dest as [never])[0]) : url;
        return below.length ? [title, to, await read(below)] : [title, to];
      }),
    );
  return read(((await doc.getOutline()) ?? []) as unknown as OutlineItem[]);
}
