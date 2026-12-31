import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '../../src/pdf/engines/assemble';
import { source } from '../helpers/fixtures';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';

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
const text = (s: string) => `BT /F1 14 Tf 20 160 Td (${s}) Tj ET`;
const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

describe('hidden layers stay hidden in new documents', () => {
  const layered = rawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [7 0 R] /D << /Order [7 0 R] /OFF [7 0 R] >> >> >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /Properties << /L 7 0 R >> >> >>',
    4: stream(`${text('Offer')} /OC /L BDC 1 0 0 rg 0 0 300 100 re f EMC`),
    5: FONT,
    7: '<< /Type /OCG /Name (Internal remarks) >>',
  });
  const plain = rawPdf({ 1: '<< /Type /Catalog /Pages 2 0 R >>', 2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', 4: stream(text('Cover')), 5: FONT });

  it('after extract, split and merge', async () => {
    expect((await renderPage(layered)).pixel(150, 150)).toEqual([255, 255, 255]);
    expect((await renderPage(await assembleNew([source(layered)], [{ source: 0, page: 0 }]))).pixel(150, 150)).toEqual([255, 255, 255]);
    const merged = await assembleNew([source(plain), source(layered)], [{ source: 0, page: 0 }, { source: 1, page: 0 }]);
    expect((await renderPage(merged, 2)).pixel(150, 150)).toEqual([255, 255, 255]);
  });

  it('when a page is added to another file (Organize)', async () => {
    const out = await assembleInPlace([source(plain), source(layered)], [{ source: 0, page: 0 }, { source: 1, page: 0 }]);
    expect((await renderPage(out, 2)).pixel(150, 150)).toEqual([255, 255, 255]);
  });
});

describe('filled-in forms', () => {
  it('still show their answers after merge, split and extract when the file leaves drawing them to the viewer', async () => {
    // /NeedAppearances true and no /AP, as LibreOffice and many form generators write it.
    const field = (n: string, value: string, y: number) => `<< /Type /Annot /Subtype /Widget /FT /Tx /T (${n}) /V (${value}) /DA (/Helv 24 Tf 0 0 1 rg) /F 4 /Rect [20 ${y} 280 ${y + 40}] /P 3 0 R >>`;
    const form = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /NeedAppearances true /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> /Fields [6 0 R] >> >>',
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >>',
      4: stream(text('Name:')),
      5: FONT,
      6: field('name', 'MMMMMMMM', 80),
    });
    /** Counts blue pixels: the answer is drawn in blue. */
    const blue = async (bytes: Uint8Array) => {
      const page = await renderPage(bytes);
      let n = 0;
      for (let y = 80; y < 120; y++) for (let x = 20; x < 280; x++) if (page.pixel(x, y)[2] > page.pixel(x, y)[0] + 80) n++;
      return n;
    };
    expect(await blue(form)).toBeGreaterThan(200);
    expect(await blue(await assembleNew([source(form)], [{ source: 0, page: 0 }]))).toBeGreaterThan(200);
  });
});

describe('links that use named destinations (LaTeX, Word, …)', () => {
  /** Page 1 links to page 2 by name; the name is the same in every file, as with "section.1". */
  const linked = (label: string, names: 'tree' | 'dictionary') => rawPdf({
    1: `<< /Type /Catalog /Pages 2 0 R ${names === 'tree' ? '/Names << /Dests << /Names [(section.1) [4 0 R /Fit]] >> >>' : '/Dests << /section.1 << /D [4 0 R /Fit] >> >>'} >>`,
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 5 0 R /Resources << /Font << /F1 7 0 R >> >> /Annots [8 0 R] >>',
    4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 6 0 R /Resources << /Font << /F1 7 0 R >> >> >>',
    5: stream(text(`${label} contents`)),
    6: stream(text(`${label} chapter`)),
    7: FONT,
    8: `<< /Type /Annot /Subtype /Link /Rect [20 150 200 180] ${names === 'tree' ? '/A << /S /GoTo /D (section.1) >>' : '/Dest /section.1'} >>`,
  });
  /** The text of the page that the first link on `pageNumber` leads to. */
  async function follow(bytes: Uint8Array, pageNumber: number): Promise<string | null> {
    const doc = await openWithPdfjs(bytes);
    const [link] = await (await doc.getPage(pageNumber)).getAnnotations();
    const dest = typeof link?.dest === 'string' ? await doc.getDestination(link.dest) : link?.dest;
    if (!Array.isArray(dest) || !dest[0]) return null;
    return (await extractText(bytes))[await doc.getPageIndex(dest[0])]!;
  }

  for (const names of ['tree', 'dictionary'] as const) {
    it(`still work after merge and extract (names in a ${names})`, async () => {
      const a = linked('A', names);
      const b = linked('B', names);
      expect(await follow(a, 1)).toBe('A chapter');
      const both = [0, 1].map((page) => ({ source: 0, page }));
      expect(await follow(await assembleNew([source(a)], both), 1)).toBe('A chapter');
      const merged = await assembleNew([source(a), source(b)], [...both, { source: 1, page: 0 }, { source: 1, page: 1 }]);
      expect([await follow(merged, 1), await follow(merged, 3)]).toEqual(['A chapter', 'B chapter']);
    });
  }

  it('lead to the page of their own file after Organize', async () => {
    const out = await assembleInPlace([source(linked('A', 'tree')), source(linked('B', 'tree'))], [{ source: 0, page: 0 }, { source: 0, page: 1 }, { source: 1, page: 0 }, { source: 1, page: 1 }]);
    expect([await follow(out, 1), await follow(out, 3)]).toEqual(['A chapter', 'B chapter']);
  });
});
