/** Empty pages between the others: as large as one of them, and with nothing else of it. */
import { PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { savePdf } from '@/pdf/engines/load';
import { assembleInPlace, assembleNew } from '../helpers/assemble';
import { makeTextPdf, source } from '../helpers/fixtures';
import { makeForm, string } from '../helpers/forms';
import { extractText, openWithPdfjs, pageInfo } from '../helpers/pdfjs';

const N = (key: string): PDFName => PDFName.of(key);
const open = (bytes: Uint8Array): Promise<PDFDocument> => PDFDocument.load(bytes, { updateMetadata: false });
const like = (page: number, rotate = 0) => ({ source: 0, page, rotate, isBlank: true });
const page = (page: number, rotate = 0) => ({ source: 0, page, rotate });
/** How large pages are on the screen. */
const sizes = async (bytes: Uint8Array): Promise<[number, number][]> => {
  const doc = await openWithPdfjs(bytes);
  return Promise.all(Array.from({ length: doc.numPages }, async (_, i) => {
    const { width, height } = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
    return [width, height] as [number, number];
  }));
};

describe('a blank page', () => {
  it('stands between the others, and is as large as the page it is made after', async () => {
    const doc = await open(await makeTextPdf({ pages: 2 }));
    const [first] = doc.getPages();
    first!.setMediaBox(-20, 30, 400, 500);
    first!.setCropBox(0, 50, 300, 200);
    first!.node.set(N('Rotate'), doc.context.obj(90));
    first!.node.set(N('UserUnit'), doc.context.obj(2));
    const bytes = await savePdf(doc);
    for (const assemble of [assembleInPlace, assembleNew]) {
      const out = await assemble([source(bytes)], [page(0), like(0), page(1), like(0, 90)]);
      expect((await open(out)).getPages().map(({ node }) => node.has(N('Contents')))).toEqual([true, false, true, false]);
      const [original, blank, , turned] = await sizes(out);
      expect(original).toEqual([400, 600]);
      expect(blank).toEqual([400, 600]);
      expect(turned).toEqual([600, 400]);
    }
  });

  it('has the size that its page takes from a group of pages', async () => {
    const doc = await open(await makeTextPdf({ pages: 1 }));
    const [only] = doc.getPages();
    only!.node.delete(N('MediaBox'));
    doc.catalog.Pages().set(N('MediaBox'), doc.context.obj([0, 0, 250, 350]));
    expect(await sizes(await assembleInPlace([source(await savePdf(doc))], [page(0), like(0)]))).toEqual([[250, 350], [250, 350]]);
  });

  it('takes nothing else along', async () => {
    const form = await makeForm(({ widget }) => [[widget({ T: string('secret'), FT: 'Tx', V: string('Maria'), Rect: [50, 700, 250, 722] })], []]);
    for (const assemble of [assembleInPlace, assembleNew]) {
      const doc = await open(await assemble([source(await savePdf(form))], [like(0)]));
      expect(doc.getPageCount()).toBe(1);
      expect(['Contents', 'Annots'].filter((key) => doc.getPage(0).node.has(N(key)))).toEqual([]);
      expect(doc.getPage(0).node.Resources()?.keys()).toEqual([]);
      expect(doc.context.enumerateIndirectObjects().some(([, object]) => /Maria|secret/.test(object.toString()))).toBe(false);
    }
  });

  it('leaves bookmarks, answers and page numbers of the others alone', async () => {
    const doc = await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', V: string('Maria'), Rect: [50, 700, 250, 722] })], []]);
    const ctx = doc.context;
    const outlines = ctx.nextRef();
    const item = ctx.register(ctx.obj({ Title: PDFString.of('End'), Parent: outlines, Dest: [doc.getPage(1).ref, 'Fit'] }));
    ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
    doc.catalog.set(N('Outlines'), outlines);
    doc.catalog.set(N('PageLabels'), ctx.obj({ Nums: [0, { S: 'r' }] }));
    const out = await openWithPdfjs(await assembleInPlace([source(await savePdf(doc))], [page(0), like(0), page(1)]));
    expect(await out.getPageLabels()).toEqual(['i', '', 'ii']);
    const [bookmark] = (await out.getOutline())!;
    expect(await out.getPageIndex((bookmark!.dest as [never])[0])).toBe(2);
    expect([...((await out.getFieldObjects()) as unknown as Map<string, unknown>).keys()]).toEqual(['name']);
  });

  it('can be all there is', async () => {
    const out = await assembleInPlace([source(await makeTextPdf({ pages: 3 }))], [like(2)]);
    expect(await pageInfo(out)).toHaveLength(1);
    expect((await extractText(out)).join('').trim()).toBe('');
  });
});
