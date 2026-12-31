import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '../../src/pdf/engines/assemble';
import { source } from '../helpers/fixtures';
import { extractText } from '../helpers/pdfjs';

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
const base = {
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R /Resources 7 0 R >>',
  4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >>',
  5: stream('/Fm Do'),
  6: stream('BT /F1 14 Tf 20 160 Td (Second page) Tj ET'),
  7: '<< /XObject << /Fm 8 0 R >> >>',
  8: stream('BT /F1 14 Tf 20 160 Td (Letterhead) Tj ET', '/Type /XObject /Subtype /Form /BBox [0 0 300 200] /Resources << /Font << /F1 9 0 R >> >>'),
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
};
const both = [0, 1].map((page) => ({ source: 0, page, rotate: 90 }));

describe('objects with small syntax errors, which viewers read without trouble', () => {
  // A number written "--5" and a font name with a space (as in PDF.js’ issue11549_reduced.pdf).
  const files = {
    'an odd number': { ...base, 7: '<< /Odd --5 /XObject << /Fm 8 0 R >> >>' },
    'a space in a font name': { ...base, 7: '<< /BaseFontList /Arial,Unicode MS /XObject << /Fm 8 0 R >> >>' },
  };
  for (const [what, objects] of Object.entries(files)) {
    it(`keep the content they refer to (${what})`, async () => {
      const input = rawPdf(objects);
      expect(await extractText(input)).toEqual(['Letterhead', 'Second page']);
      expect(await extractText(await assembleInPlace([source(input)], both))).toEqual(['Letterhead', 'Second page']);
      expect(await extractText(await assembleNew([source(input)], both))).toEqual(['Letterhead', 'Second page']);
    });
  }
});

describe('streams whose length is written after them', () => {
  it('are read to their real end when the text itself contains “endstream”', async () => {
    const data = 'BT /F1 14 Tf 20 160 Td (The endstream keyword) Tj ET';
    const input = rawPdf({ ...base, 6: `<< /Length 10 0 R >>\nstream\n${data}\nendstream`, 10: String(data.length) });
    expect((await extractText(input))[1]).toBe('The endstream keyword');
    expect((await extractText(await assembleInPlace([source(input)], both)))[1]).toBe('The endstream keyword');
  });
});
