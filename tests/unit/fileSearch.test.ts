import { PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { findInFile } from '../../src/pdf/engines/fileSearch';
import { source } from '../helpers/fixtures';
import { objectPdf, stream } from '../helpers/objectPdf';

const catalog = (extra: string) => ({ 1: `<< /Type /Catalog /Pages 2 0 R ${extra} >>` });
const secondPage = (extra: string) => ({ 4: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] ${extra} >>` });

/** Two pages without text. The name is stored somewhere else in the file. */
const pdf = (extra: Record<number, string>) => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>',
  4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>',
  ...extra,
});
const search = async (bytes: Uint8Array, text = 'Jane Roe', caseSensitive = false) => {
  const { words, unread } = await findInFile(source(bytes), [{ text, caseSensitive }]);
  return { ...words[0]!, unread };
};
const utf16 = (text: string) => `<feff${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`;
const field = (extra: string) => `<< /FT /Tx /T (name) ${extra} >>`;

describe('finding words that a file stores outside of its text', () => {
  const files: Record<string, Record<number, string>> = {
    properties: { ...catalog('/Metadata 21 0 R'), 21: stream('<x:xmpmeta><rdf:li>Jane </rdf:li><rdf:li>Roe</rdf:li></x:xmpmeta>', '/Type /Metadata /Subtype /XML') },
    bookmarks: { ...catalog('/Outlines 21 0 R'), 21: '<< /First 22 0 R /Last 22 0 R /Count 1 >>', 22: `<< /Title ${utf16('Letter from Jane Roe')} /Parent 21 0 R /Dest [3 0 R /Fit] >>` },
    tags: { ...catalog('/StructTreeRoot 21 0 R'), 21: '<< /Type /StructTreeRoot /K [22 0 R] >>', 22: '<< /S /Figure /P 21 0 R /Pg 3 0 R /Alt (Jane Roe at work) /K [] >>' },
    files: { ...catalog('/Names << /EmbeddedFiles << /Names [(cv) 21 0 R] >> >>'), 21: '<< /Type /Filespec /F (cv.txt) /Desc (Jane Roe) /EF << /F 22 0 R >> >>', 22: stream('...', '/Type /EmbeddedFile') },
    scripts: { ...catalog('/OpenAction << /S /JavaScript /JS 21 0 R >>'), 21: stream('app.alert\\("Jane Roe"\\)') },
    fields: { ...catalog('/AcroForm << /Fields [21 0 R] >>'), 21: field('/V (Jane Roe)') },
    linkTargets: { ...catalog('/Names << /Dests << /Names [(jane roe) [3 0 R /Fit]] >> >>') },
    pageLabels: { ...catalog('/PageLabels << /Nums [0 << /S /D /P (Jane Roe, page ) >>] >>') },
    layers: { ...catalog('/OCProperties << /OCGs [21 0 R] /D << /Order [21 0 R] >> >>'), 21: '<< /Type /OCG /Name (Notes of Jane Roe) >>' },
    other: { ...catalog('/PieceInfo << /App << /Private << /Path (C:\\\\Jane Roe\\\\cv.doc) >> >> >>') },
  };
  it.each(Object.entries(files))('%s', async (place, extra) => {
    expect(await search(pdf(extra))).toMatchObject({ pages: [], places: [place] });
    expect(await search(pdf(extra), 'John Roe')).toMatchObject({ pages: [], places: [] });
  });

  it('tells the page of notes, links and form fields', async () => {
    const link = (uri: string) => `<< /Type /Annot /Subtype /Link /Rect [0 0 9 9] /A << /S /URI /URI (${uri}) >> >>`;
    const onPage: Record<string, Record<number, string>> = {
      'the author of a note': { 21: '<< /Type /Annot /Subtype /Text /Rect [0 0 9 9] /T (Jane Roe) >>' },
      'the address of a link': { 21: link('https://example.com/?name=Jane%20Roe') },
      'an address with a plus sign': { 21: link('https://example.com/?name=Jane+Roe') },
      'the name of a group of fields': { ...catalog('/AcroForm << /Fields [22 0 R] >>'), 21: '<< /Type /Annot /Subtype /Widget /FT /Tx /Rect [0 0 9 9] /T (city) /Parent 22 0 R >>', 22: '<< /T (Jane Roe) /Kids [21 0 R 23 0 R] >>', 23: field('/Parent 22 0 R /V (Boston)') },
      'the choices of a button': { 21: '<< /Type /Annot /Subtype /Widget /FT /Btn /Rect [0 0 9 9] /AP << /N << /Jane#20Roe 22 0 R /Off 22 0 R >> >> /AS /Off >>', 22: stream('', '/Type /XObject /Subtype /Form /BBox [0 0 9 9]') },
      'the reason of a signature': { 21: '<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 9 9] /V << /Type /Sig /Reason (Checked by Jane Roe) >> >>' },
      'formatted text': { 21: '<< /Type /Annot /Subtype /FreeText /Rect [0 0 9 9] /RC (<body><p>Ja<b>ne</b> R&#111;e</p></body>) >>' },
    };
    for (const [what, extra] of Object.entries(onPage)) {
      expect(await search(pdf({ ...secondPage('/Annots [21 0 R]'), ...extra })), what).toMatchObject({ pages: [1], places: [] });
    }
  });

  it('reads the texts that a page stores for copying and reading aloud', async () => {
    const marked = pdf({ ...secondPage('/Contents 21 0 R'), 21: stream('/Span << /ActualText (Jane Roe) >> BDC EMC') });
    expect(await search(marked)).toMatchObject({ pages: [1], places: [] });
  });

  it('knows link targets by their name wherever it occurs', async () => {
    const old = pdf({ ...catalog('/Dests << /Jane#20Roe [3 0 R /Fit] >>'), ...secondPage('/Annots [<< /Subtype /Link /Rect [0 0 9 9] /Dest /Jane#20Roe >>]') });
    expect(await search(old)).toMatchObject({ pages: [], places: ['linkTargets'] });
  });

  it('reads UTF-8 with and without a mark', async () => {
    for (const mark of ['\u00ef\u00bb\u00bf', '']) {
      const bytes = pdf({ ...secondPage('/Annots [21 0 R]'), 21: `<< /Subtype /Text /Rect [0 0 9 9] /Contents (${mark}J\u00c3\u00bcrgen) >>` });
      expect(await search(bytes, 'jürgen')).toMatchObject({ pages: [1] });
    }
  });

  it('reads long scripts to the end', async () => {
    const script = pdf({ ...catalog('/Names << /JavaScript << /Names [(init) << /S /JavaScript /JS 21 0 R >>] >> >>'), 21: stream(`${'// comment \n'.repeat(30_000)}var owner = "Jane Roe";`) });
    expect(await search(script)).toMatchObject({ places: ['scripts'] });
  });

  it('finds the title and author of the document', async () => {
    const doc = await PDFDocument.load(pdf({}), { updateMetadata: false });
    doc.setAuthor('JANE ROE');
    expect(await search(await doc.save())).toMatchObject({ places: ['properties'] });
    expect(await search(await doc.save(), 'Jane Roe', true)).toMatchObject({ places: [] });
  });

  it('reads all of an encrypted file', async () => {
    const doc = await PDFDocument.load(pdf({}), { updateMetadata: false });
    doc.setAuthor('Jane Roe');
    doc.encrypt({ userPassword: '', ownerPassword: 'owner', algorithm: 'AES-256' });
    expect(await search(await doc.save())).toEqual({ pages: [], places: ['properties'], unread: [] });
  });

  it('tells apart the words it was asked for', async () => {
    const { words } = await findInFile(source(pdf({ ...files.layers, ...secondPage('/Annots [<< /Subtype /Text /Rect [0 0 9 9] /Contents (Roe) >>]') })), [{ text: 'Roe', caseSensitive: false }, { text: 'Jane', caseSensitive: true }, { text: 'Joe', caseSensitive: false }]);
    expect(words).toEqual([{ pages: [1], places: ['layers'] }, { pages: [], places: ['layers'] }, { pages: [], places: [] }]);
  });

  it('skips strings that are not words for a reader', async () => {
    const technical = pdf({
      ...catalog('/OutputIntents [<< /S /GTS_PDFA1 /OutputConditionIdentifier (Jane) >>] /Lang (Jane)'),
      ...secondPage('/Resources << /Font << /F1 21 0 R >> /ColorSpace << /C1 [/Indexed /DeviceRGB 1 (Jane..)] >> >> /Annots [22 0 R]'),
      21: '<< /Type /Font /Subtype /TrueType /BaseFont /Jane /FontDescriptor << /Type /FontDescriptor /FontName /Jane /FontFamily (Jane) >> >>',
      22: '<< /Subtype /FreeText /Rect [0 0 9 9] /DA (/Jane 12 Tf) /DS (font: Jane) /RC (<p style="font-family:Jane" xmlns="http://Jane">Hello</p>) /M (D:20260101120000Z) /NM (3f2504e0-4f89-11d3-9a0c-0305e82c3301) >>',
    });
    for (const word of ['Jane', '2026', '4f89']) expect(await search(technical, word), word).toMatchObject({ pages: [], places: [] });
  });

  it('says what it cannot read', async () => {
    expect((await search(pdf({}))).unread).toEqual([]);
    expect((await search(pdf(files.files!))).unread).toEqual(['files']);
    expect((await search(pdf(files.other!))).unread).toEqual(['programData']);
    const signed = { ...catalog('/AcroForm << /Fields [21 0 R] >>'), 21: '<< /FT /Sig /T (Signature) /V << /Type /Sig /ByteRange [0 0 0 0] /Contents (Jane Roe) >> >>' };
    expect(await search(pdf(signed))).toEqual({ pages: [], places: [], unread: ['signatures'] });
    const unknown = stream('...', '/Filter /BrotliDecode');
    for (const extra of [{ ...secondPage('/Contents 21 0 R'), 21: unknown }, { ...catalog('/Metadata 21 0 R'), 21: stream('...', '/Type /Metadata /Subtype /XML /Filter /BrotliDecode') }, { ...catalog('/OpenAction << /S /JavaScript /JS 21 0 R >>'), 21: unknown }, { ...secondPage('/Annots [21 0 R]'), 21: '[ (Jane Roe) << ]' }]) {
      expect(await search(pdf(extra))).toEqual({ pages: [], places: [], unread: ['unknownFormats'] });
    }
  });
});
