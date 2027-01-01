/** Files with odd or broken details that the engines must take in their stride. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFContext } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '../helpers/assemble';
import { base, encryptedPdf } from '../helpers/encrypted';
import { makeTextPdf } from '../helpers/fixtures';
import { extractText } from '../helpers/pdfjs';
import { loadPdf } from '@/pdf/engines/load';
import { getSecurityInfo } from '@/pdf/engines/security';
import { helvetica, latin1, rawPdf } from '../helpers/rawPdf';

const save = (doc: PDFDocument): Promise<Uint8Array> => doc.save({ useObjectStreams: false });
const source = (bytes: Uint8Array) => ({ bytes, name: 'test.pdf' });
const N = (key: string): PDFName => PDFName.of(key);

const DEPTH = 60;

describe('damaged and unusual files', () => {
  it('do not take forever when dictionaries are never closed', async () => {
    const good = new TextDecoder('latin1').decode(await save(await rawPdf(() => [{ content: 'BT ET' }])));
    const broken = good.replace('1 0 obj', `90 0 obj\n${'<< /A '.repeat(DEPTH)}\nendobj\n1 0 obj`);
    const start = performance.now();
    const { doc } = await loadPdf(source(latin1(broken)));
    expect(doc.getPageCount()).toBe(1);
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('do not show new objects where an old one is missing', async () => {
    const doc = await rawPdf(() => [{ content: 'BT ET' }]);
    const missing = PDFRef.of(doc.context.largestObjectNumber + 1);
    doc.catalog.set(N('Missing'), missing);
    const loaded = (await loadPdf(source(await save(doc)))).doc;
    expect(loaded.context.register(PDFString.of('new'))).not.toBe(missing);
    expect(loaded.catalog.lookup(N('Missing'))).toBeUndefined();
  });

  it.each(['%PDF-1.', '%PDF-', '%PDF-1.x'])('open when the first line is “%s”', async (header) => {
    const bytes = new TextDecoder('latin1').decode(await save(await rawPdf(() => [{ content: 'BT ET' }])));
    expect((await loadPdf(source(latin1(bytes.replace(/^%PDF-1\.\d/, header))))).doc.getPageCount()).toBe(1);
  });

  it.each([['45', 90], ['(90)', 90], ['450', 180], ['-90', 0]])('turn a page with /Rotate %s as viewers show it', async (value, expected) => {
    const doc = await rawPdf(() => [{ content: 'BT ET', rotate: 90 }]);
    const bytes = latin1(new TextDecoder('latin1').decode(await save(doc)).replace(/\/Rotate 90/, `/Rotate ${value}`));
    const out = await PDFDocument.load(await assembleInPlace([source(bytes)], [{ source: 0, page: 0, rotate: 90 }]));
    expect(out.getPage(0).getRotation().angle).toBe(expected);
  });

  it('are described correctly when they do not state the key length', async () => {
    const doc = await rawPdf(() => [{ content: 'BT ET' }]);
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', V: 4, R: 4, P: -4, CF: { StdCF: { CFM: 'V2' } }, StmF: 'StdCF', StrF: 'StdCF', O: PDFString.of('x'), U: PDFString.of('x') }));
    expect((await getSecurityInfo(source(await save(doc)))).algorithm).toBe('RC4 128-bit');
  });
});

/** As after a download that was interrupted shortly before its end. Viewers open such files. */
describe('files without their last bytes', () => {
  const text = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes);
  /** The file up to the place where `word` is found last, and some bytes more. */
  const until = (bytes: Uint8Array, word: string, more = 0): Uint8Array => bytes.slice(0, text(bytes).lastIndexOf(word) + more);

  it.each([
    ['the table of objects', 'xref\n0', 0],
    ['the trailer', 'trailer', 0],
    ['the content of the trailer', 'trailer', 7],
    ['a part of the trailer', '/Root', 0],
    ['the end of the trailer', '/Root', 12],
    ['the word startxref', 'startxref', 4],
    ['the number after startxref', 'startxref', 9],
    ['the end of file mark', '%%EOF', 0],
  ])('open when %s is missing', async (_, word, more) => {
    const doc = await PDFDocument.load(await makeTextPdf({ pages: 3 }));
    doc.setTitle('Half a file');
    const cut = until(await save(doc), word, more);
    const loaded = (await loadPdf(source(cut))).doc;
    expect(loaded.getPageCount()).toBe(3);
    const out = await assembleInPlace([source(cut)], [2, 0, 1].map((page) => ({ source: 0, page })));
    expect(await extractText(out)).toEqual([2, 0, 1].map((page) => expect.stringContaining(`Page ${page + 1}`)));
  });

  it('keep what the trailer says up to there', async () => {
    const doc = await PDFDocument.load(await makeTextPdf({ pages: 1 }));
    doc.setTitle('Half a file');
    const bytes = await save(doc);
    const info = /\/Info \d+ \d+ R/.exec(text(bytes))![0];
    expect((await loadPdf(source(until(bytes, info, info.length)))).doc.getTitle()).toBe('Half a file');
  });

  it('are not taken for unprotected ones', async () => {
    const locked = encryptedPdf(base, { user: 'secret', aes: true });
    for (const cut of [until(locked, '>>'), until(locked, '/ID'), until(locked, '/Encrypt'), until(locked, 'trailer')]) {
      await expect(loadPdf(source(cut))).rejects.toMatchObject({ code: 'ENCRYPTED' });
    }
    const whole = await loadPdf({ ...source(until(locked, 'startxref')), password: 'secret' });
    expect(whole.wasEncrypted).toBe(true);
  });
});

describe('pages taken out of a form', () => {
  const widget = (c: PDFContext, extra: Record<string, unknown>): PDFRef =>
    c.register(c.obj({ Type: 'Annot', Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: PDFString.of('button'), Rect: [0, 0, 50, 20], ...extra } as never));

  it('lose actions that name fields, wherever they hide', async () => {
    const doc = await rawPdf((c) => {
      const secret = c.register(c.obj({ FT: 'Tx', T: PDFString.of('salary'), V: PDFString.of('98000') }));
      const reset = { S: 'ResetForm', Fields: [secret] };
      const buttons = [widget(c, { A: { S: 'URI', URI: PDFString.of('https://example.com'), Next: [reset] } }), widget(c, { AA: { U: reset } })];
      c.lookup(c.trailerInfo.Root, PDFDict).set(N('AcroForm'), c.obj({ Fields: [secret, ...buttons] }));
      return [{ content: 'BT /F1 9 Tf (Page) Tj ET', resources: { Font: { F1: helvetica(c) } }, extra: { Annots: buttons } }];
    });
    const out = await PDFDocument.load(await assembleNew([source(await save(doc))], [{ source: 0, page: 0 }]));
    const annots = out.getPage(0).node.lookup(N('Annots'), PDFArray);
    expect(annots.size()).toBe(2);
    for (let i = 0; i < 2; i++) expect(annots.lookup(i, PDFDict).keys().map(String)).not.toEqual(expect.arrayContaining(['/AA']));
    expect(out.context.enumerateIndirectObjects().some(([, object]) => object.toString().includes('98000'))).toBe(false);
  });
});
