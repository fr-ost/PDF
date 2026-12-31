import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import { assembleInPlace, assembleNew } from '../../src/pdf/engines/assemble';
import { source } from '../helpers/fixtures';
import { extractText, openWithPdfjs } from '../helpers/pdfjs';

/** Writes a PDF from object bodies (object 1 is the catalog). */
function rawPdf(objects: Record<number, string>): Uint8Array {
  const offsets = new Map<number, number>();
  let out = '%PDF-1.7\n';
  for (const [n, body] of Object.entries(objects)) {
    offsets.set(Number(n), out.length);
    out += `${n} 0 obj\n${body}\nendobj\n`;
  }
  const size = Math.max(...offsets.keys()) + 1;
  const entries = Array.from({ length: size }, (_, n) => (offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'));
  out += `xref\n0 ${size}\n${entries.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
const stream = (data: string, dict = '') => `<< /Length ${data.length} ${dict} >>\nstream\n${data}\nendstream`;
const text = (s: string) => stream(`BT /F1 14 Tf 20 160 Td (${s}) Tj ET`);
const page = (contents: number, extra = '') => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} 0 R /Resources << /Font << /F1 9 0 R >> >> ${extra} >>`;
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const pages = (...indices: number[]) => indices.map((p) => ({ source: 0, page: p }));

/** Whether a text is anywhere in a file: in an object, or in a stream once decoded. */
async function contains(bytes: Uint8Array, needle: string): Promise<boolean> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context.enumerateIndirectObjects().some(([, o]) => (o instanceof PDFRawStream ? `${o.dict}${Buffer.from(decodePDFRawStream(o).decode()).toString('latin1')}` : String(o)).includes(needle));
}

describe('answers typed on a deleted page leave the file with it', () => {
  // Page 1: the field "name" and a button. Page 2: the field "salary" (its value sits on the field, above the widget).
  const form = (acroForm = '', button = '', extra: Record<number, string> = {}) => rawPdf({
    1: `<< /Type /Catalog /Pages 2 0 R /AcroForm << /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv 9 0 R >> >> /Fields [10 0 R 11 0 R 12 0 R] ${acroForm} >> >>`,
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: page(5, '/Annots [10 0 R 12 0 R]'),
    4: page(6, '/Annots [14 0 R]'),
    5: text('One'),
    6: text('Two'),
    9: FONT,
    10: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Alice) /Rect [20 100 120 120] /P 3 0 R /AP << /N 20 0 R >> >>',
    11: '<< /FT /Tx /T (salary) /V (SECRET-98000) /Kids [14 0 R] >>',
    12: `<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (button) /Rect [150 100 220 120] /P 3 0 R /AP << /N 20 0 R >> ${button} >>`,
    14: '<< /Type /Annot /Subtype /Widget /Parent 11 0 R /Rect [20 100 120 120] /P 4 0 R /AP << /N 20 0 R >> >>',
    20: stream('0.9 g 0 0 100 20 re f', '/Type /XObject /Subtype /Form /BBox [0 0 100 20]'),
    ...extra,
  });
  const files = {
    'the form lists it in its calculation order': form('/CO [11 0 R]'),
    'a Reset button lists it': form('', '/A << /S /ResetForm /Fields [10 0 R 11 0 R] >>'),
    'a Submit button lists it': form('', '/A << /S /SubmitForm /F << /FS /URL /F (https://example.com) >> /Fields [10 0 R 11 0 R] >>'),
    'the form has XFA data (tax and government forms)': form('/XFA 21 0 R', '', { 21: stream('<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><name>Alice</name><salary>SECRET-98000</salary></xfa:data></xfa:datasets>') }),
  };
  for (const [when, input] of Object.entries(files)) {
    it(`even when ${when}`, async () => {
      expect(await contains(input, 'SECRET-98000')).toBe(true);
      expect(await contains(await assembleInPlace([source(input)], pages(0)), 'SECRET-98000')).toBe(false); // Delete
      expect(await contains(await assembleNew([source(input)], pages(0)), 'SECRET-98000')).toBe(false); // Extract
    });
  }
});

describe('what still points at a deleted page', () => {
  it('links and bookmarks that use a named destination are removed like the others', async () => {
    const input = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R /Names << /Dests << /Names [(chapter.1) [3 0 R /Fit] (chapter.2) [4 0 R /Fit]] >> >> /Outlines 12 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
      3: page(5, '/Annots [10 0 R 11 0 R]'),
      4: page(6),
      5: text('One'),
      6: text('Two'),
      9: FONT,
      10: '<< /Type /Annot /Subtype /Link /Rect [20 150 80 180] /Dest (chapter.1) >>',
      11: '<< /Type /Annot /Subtype /Link /Rect [90 150 180 180] /A << /S /GoTo /D (chapter.2) >> >>',
      12: '<< /Type /Outlines /First 13 0 R /Last 14 0 R /Count 2 >>',
      13: '<< /Title (Chapter 1) /Parent 12 0 R /Next 14 0 R /Dest (chapter.1) >>',
      14: '<< /Title (Chapter 2) /Parent 12 0 R /Prev 13 0 R /A << /S /GoTo /D (chapter.2) >> >>',
    });
    const doc = await openWithPdfjs(await assembleInPlace([source(input)], pages(0)));
    expect((await (await doc.getPage(1)).getAnnotations()).map((a) => a.dest)).toEqual(['chapter.1']);
    expect((await doc.getOutline()).map((o) => o.title)).toEqual(['Chapter 1']);
  });

  it('a button that jumps there stays on its page', async () => {
    const input = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [10 0 R] >> >>',
      2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
      3: page(5),
      4: page(6, '/Annots [10 0 R]'),
      5: text('Contents'),
      6: text('Chapter'),
      9: FONT,
      10: '<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (back) /Rect [150 100 250 130] /P 4 0 R /AP << /N 20 0 R >> /A << /S /GoTo /D [3 0 R /Fit] >> >>',
      20: stream('0.2 0.4 0.9 rg 0 0 100 30 re f', '/Type /XObject /Subtype /Form /BBox [0 0 100 30]'),
    });
    const doc = await openWithPdfjs(await assembleInPlace([source(input)], pages(1)));
    expect((await (await doc.getPage(1)).getAnnotations()).map((a) => a.fieldName)).toEqual(['back']);
  });
});

describe('page labels', () => {
  it('stay with their pages after deleting and reordering', async () => {
    const labels = ['i', 'ii', 'iii', '1', '2', '3'];
    const input = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /r >> 3 << /S /D >>] >> >>',
      2: '<< /Type /Pages /Kids [11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R] /Count 6 >>',
      9: FONT,
      ...Object.fromEntries(labels.map((_, i) => [11 + i, page(21 + i)])),
      ...Object.fromEntries(labels.map((label, i) => [21 + i, text(label)])),
    });
    const shown = async (bytes: Uint8Array) => (await openWithPdfjs(bytes)).getPageLabels();
    expect(await shown(input)).toEqual(await extractText(input)); // each page prints its own label
    for (const plan of [pages(1, 2, 3, 4, 5), pages(3, 4, 5, 0, 1, 2)]) {
      const out = await assembleInPlace([source(input)], plan);
      expect(await shown(out)).toEqual(await extractText(out));
    }
  });
});
