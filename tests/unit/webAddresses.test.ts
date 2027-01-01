/** Web links may leave out the beginning of their address if the document says how all of them begin. */
import { PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '../helpers/assemble';
import { makeTextPdf, source } from '../helpers/fixtures';
import { give, notesOn, pagesWithNotes } from '../helpers/notes';
import { openWithPdfjs } from '../helpers/pdfjs';

const ADDRESSES = ['guide.html#part', '../prices', 'https://other.example/a', 'mailto:info@example.com'];
const COMPLETE = ['https://example.com/docs/guide.html#part', 'https://example.com/prices', 'https://other.example/a', 'mailto:info@example.com'];

async function manual(Base: string | undefined): Promise<PDFDocument> {
  const doc = await pagesWithNotes(({ note }) => [ADDRESSES.map((url, i) => note('Link', [72, 700 - 30 * i, 200, 720 - 30 * i], { A: { S: 'URI', URI: PDFString.of(url) } })), []]);
  if (Base !== undefined) give(doc.catalog, { URI: { Base: PDFString.of(Base) } });
  return doc;
}
/** What a reader opens, page by page. */
async function opened(bytes: Uint8Array): Promise<(string | undefined)[][]> {
  const document = await openWithPdfjs(bytes);
  try {
    return await Promise.all(Array.from({ length: document.numPages }, async (_, i) => ((await (await document.getPage(i + 1)).getAnnotations()) as { url?: string }[]).map(({ url }) => url)));
  } finally {
    await document.loadingTask.destroy();
  }
}

describe('links with incomplete addresses', () => {
  it('still open the same pages in a new file', async () => {
    const original = await (await manual('https://example.com/docs/')).save();
    expect(await opened(original)).toEqual([COMPLETE, []]);
    expect(await opened(await assembleNew([source(original)], [{ source: 0, page: 0 }]))).toEqual([COMPLETE]);
    const other = source(await makeTextPdf({ pages: 1 }));
    expect(await opened(await assembleInPlace([other, source(original)], [{ source: 0, page: 0 }, { source: 1, page: 0 }]))).toEqual([[], COMPLETE]);
  });

  it('stay as they are if nobody knows what is missing', async () => {
    for (const base of [undefined, 'nowhere']) {
      const out = await PDFDocument.load(await assembleNew([source(await (await manual(base)).save())], [{ source: 0, page: 0 }]));
      const addresses = out.getPage(0).node.Annots()!.asArray().map((ref) => out.context.lookup(ref, PDFDict).lookup(PDFName.of('A'), PDFDict).lookup(PDFName.of('URI'), PDFString).asString());
      expect(addresses).toEqual(ADDRESSES);
    }
  });

  it('are complete in the editor', async () => {
    expect((await notesOn(await manual('https://example.com/docs/'))).map(({ url }) => url)).toEqual(COMPLETE);
    expect((await notesOn(await manual(undefined))).map(({ url }) => url)).toEqual(ADDRESSES);
  });
});
