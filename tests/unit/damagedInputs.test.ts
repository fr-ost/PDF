/** Files with odd or broken details that the engines must take in their stride. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFContext } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '@/pdf/engines/assemble';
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
