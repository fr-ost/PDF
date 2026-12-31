/** Files attached to a document go along when all its pages do. */
import { PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { savePdf } from '@/pdf/engines/load';
import { assembleInPlace, assembleNew, splitDocument, type PagePlanItem } from '../helpers/assemble';
import { source } from '../helpers/fixtures';
import { openWithPdfjs } from '../helpers/pdfjs';

async function fileWith(pages: number, attached: Record<string, string>, change?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 300]);
  for (const [name, content] of Object.entries(attached)) await doc.attach(new TextEncoder().encode(content), name, { mimeType: 'text/plain', description: `About ${name}` });
  await doc.flush();
  change?.(doc);
  return savePdf(doc);
}

/** What another reader finds attached: the name, the content and the description of each file. */
async function attachedTo(bytes: Uint8Array): Promise<string[]> {
  const doc = await openWithPdfjs(bytes);
  const found: string[] = [];
  for (const [id, { filename, description }] of (await doc.getAttachments()) ?? []) {
    const content = new TextDecoder().decode((await doc.getAttachmentContent(id)) as Uint8Array);
    found.push(`${filename}: ${content} (${description})`);
  }
  return found.sort();
}

const all = (sourceIndex: number, count: number): PagePlanItem[] => Array.from({ length: count }, (_, page) => ({ source: sourceIndex, page }));

describe('attached files', () => {
  it('of all merged files are in the new one, also those with the same name', async () => {
    const sources = [source(await fileWith(1, { 'data.csv': 'first', 'Žofie.txt': 'zwei' })), source(await fileWith(2, {})), source(await fileWith(1, { 'data.csv': 'other' }))];
    expect(await attachedTo(await assembleNew(sources, [...all(0, 1), ...all(1, 2), ...all(2, 1)]))).toEqual(['data.csv: first (About data.csv)', 'data.csv: other (About data.csv)', 'Žofie.txt: zwei (About Žofie.txt)']);
  });

  it('are added to those of the file that pages are put into', async () => {
    const sources = [source(await fileWith(2, { 'a.txt': 'A', 'c.txt': 'C' })), source(await fileWith(1, { 'b.txt': 'B', 'c.txt': 'D' }))];
    expect(await attachedTo(await assembleInPlace(sources, [...all(1, 1), { source: 0, page: 1 }]))).toEqual(['a.txt: A (About a.txt)', 'b.txt: B (About b.txt)', 'c.txt: C (About c.txt)', 'c.txt: D (About c.txt)']);
  });

  it('stay behind when some of the pages do', async () => {
    const file = source(await fileWith(2, { 'secret.txt': 'S' }));
    expect(await attachedTo(await assembleNew([file], [{ source: 0, page: 1 }]))).toEqual([]);
    const parts = await splitDocument(file, [[0], [1]], []);
    expect(await Promise.all(parts.map(({ bytes }) => attachedTo(bytes)))).toEqual([[], []]);
    expect(await attachedTo(await assembleInPlace([source(await fileWith(1, {})), file], [...all(0, 1), { source: 1, page: 0 }]))).toEqual([]);
  });

  it('are found in lists of lists, which can be damaged', async () => {
    const file = await fileWith(1, { 'a.txt': 'A', 'b.txt': 'B' }, ({ catalog, context }) => {
      const names = catalog.lookup(PDFName.of('Names'), PDFDict);
      const list = names.lookup(PDFName.of('EmbeddedFiles'), PDFDict);
      const root = context.nextRef();
      context.assign(root, context.obj({ Kids: [context.obj({ Kids: [context.register(list), root] }), root, 42] }));
      names.set(PDFName.of('EmbeddedFiles'), root);
    });
    expect(await attachedTo(await assembleNew([source(await fileWith(1, {})), source(file)], [...all(0, 1), ...all(1, 1)]))).toEqual(['a.txt: A (About a.txt)', 'b.txt: B (About b.txt)']);
  });
});
