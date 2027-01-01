import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts, type PDFFont } from '@cantoo/pdf-lib';
import { objectPdf, stream } from '../helpers/objectPdf';
import { findInPdf } from '../helpers/pdfjs';

let helvetica: PDFFont;
beforeAll(async () => {
  helvetica = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
});
/** How far the area goes on into a space beside the word. */
const INTO_SPACE = 0.8 * 2.78;
/** Without kerning. */
const width = (text: string, size: number) => [...text].reduce((sum, letter) => sum + helvetica.widthOfTextAtSize(letter, size), 0);

/** Fonts whose codes stand for other characters. */
const toUnicode = (map: Record<string, string>) => stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange ${Object.keys(map).length} beginbfchar ${Object.entries(map).map(([code, text]) => `<${Buffer.from(code).toString('hex')}> <${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`).join(' ')} endbfchar endcmap end end`);

/** A page of 600 × 200 points. F1 is Helvetica, F2 Helvetica bold, F3 Courier. */
const pdf = (content: string, extra: Record<number, string> = {}, pageExtra = '') => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Contents 4 0 R /Resources 5 0 R ${pageExtra} >>`,
  4: stream(content),
  5: '<< /Font 6 0 R /XObject << /X1 20 0 R >> /ExtGState << /G1 << /Font [7 0 R 10] >> >> >>',
  6: '<< /F1 7 0 R /F2 8 0 R /F3 9 0 R /F4 21 0 R >>',
  7: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  8: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /ToUnicode 10 0 R >>',
  10: toUnicode({}),
  ...extra,
});

const BEFORE = 'Patient ................................ ';
const LINE = `(${BEFORE}Smith, born 1980 in Berlin) Tj`;

/** Letters of size 10 whose baseline is 100 points from the top, from `left` to `right`. */
async function expectCovered(bytes: Uint8Array, word: string, left: number, right: number): Promise<void> {
  const matches = await findInPdf(bytes, word);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toHaveLength(1);
  const { x, y, w, h } = matches[0]![0]!;
  expect(x).toBeLessThanOrEqual(left);
  expect(x).toBeGreaterThan(left - 5);
  expect(x + w).toBeGreaterThanOrEqual(right);
  expect(x + w).toBeLessThan(right + 5);
  expect(y).toBeLessThan(92);
  expect(y + h).toBeGreaterThan(102);
}

describe('the area of a word that is found', () => {
  it('is exact after many narrow characters', async () => {
    const left = 40 + width(BEFORE, 10);
    await expectCovered(pdf(`BT /F1 10 Tf 40 100 Td ${LINE} ET`), 'Smith', left, left + width('Smith', 10));
  });

  it('is exact before many narrow characters', async () => {
    await expectCovered(pdf('BT /F1 10 Tf 40 100 Td (Mr Smith ........................................ page 12) Tj ET'), 'Smith', 40 + width('Mr ', 10), 40 + width('Mr Smith', 10));
  });

  it('follows the spacing and scaling of the text', async () => {
    const at = (text: string) => 40 + (width(text, 10) + text.length * 2 + (text.split(' ').length - 1) * 5) * 0.5;
    await expectCovered(pdf(`BT /F1 10 Tf 2 Tc 5 Tw 50 Tz 3 Ts 40 97 Td ${LINE} ET`), 'Smith', at(BEFORE), at(`${BEFORE}Smith`));
  });

  it('follows every way to move and size the text', async () => {
    const left = 40 + width(BEFORE, 10);
    const right = left + width('Smith', 10);
    for (const content of [
      `BT /G1 gs 40 100 Td ${LINE} ET`,
      `BT /F1 5 Tf 2 0 0 2 40 100 Tm ${LINE} ET`,
      `q 0.5 0 0 0.5 20 50 cm BT /F1 20 Tf 40 100 Td ${LINE} ET Q`,
      `BT /F1 10 Tf 40 130 Td 10 TL (First) Tj T* (Second) Tj T* (Third) Tj ${LINE.replace('Tj', "'")} ET`,
      `BT /F1 10 Tf 30 114 Td (First) Tj 10 -14 TD ${LINE} ET`,
      `BT /F1 10 Tf 40 100 Td [(${BEFORE.slice(0, 10)}) 100 (${BEFORE.slice(10)}) -100 (Smith) 40 (, born 1980)] TJ ET`,
    ]) await expectCovered(pdf(content), 'Smith', left, right);
  });

  it('ends before the words beside it', async () => {
    const [left, right, gap] = [40 + width('made for ', 10), 40 + width('made for Smith', 10), width(' ', 10)];
    for (const [content, rotate] of [
      ['BT /F1 10 Tf 40 100 Td (made for Smith last week) Tj ET', 0],
      ['BT /F1 10 Tf 40 100 Td (made for) Tj /F2 10 Tf ( ) Tj /F1 10 Tf (Smith) Tj ( last week) Tj ET', 0],
      ['BT /F1 10 Tf 40 100 Td (made for Smith last week) Tj ET', 180],
    ] as const) {
      const [[area] = []] = await findInPdf(pdf(content, {}, `/Rotate ${rotate}`), 'Smith');
      const [start, end] = rotate === 180 ? [600 - area!.x - area!.w, 600 - area!.x] : [area!.x, area!.x + area!.w];
      // Slanted letters need some room on both sides.
      expect(start).toBeGreaterThan(left - gap);
      expect(start).toBeLessThan(left - 0.15 * 10);
      expect(end).toBeLessThan(right + gap);
      expect(end).toBeGreaterThan(right + 0.15 * 10);
    }
  });

  it('is exact in a form that is scaled and moved', async () => {
    const left = 20 + width(BEFORE, 10);
    const form = stream(`BT /F1 5 Tf 0 10 Td ${LINE} ET`, '/Type /XObject /Subtype /Form /BBox [0 0 600 200] /Matrix [2 0 0 2 10 0] /Resources 5 0 R');
    await expectCovered(pdf('q 1 0 0 1 10 80 cm /X1 Do Q', { 20: form }), 'Smith', left, left + width('Smith', 10));
  });

  it('is exact in a font that is made of drawings', async () => {
    const font = '<< /Type /Font /Subtype /Type3 /FontMatrix [0.01 0 0 0.01 0 0] /FontBBox [0 -20 100 80] /FirstChar 97 /LastChar 99 /Widths [20 100 50] /Encoding << /Differences [97 /a /b /c] >> /CharProcs << /a 22 0 R /b 22 0 R /c 22 0 R >> /ToUnicode 23 0 R >>';
    const bytes = pdf('BT /F4 10 Tf 40 100 Td (aaaaaaaaaabcb) Tj ET', { 21: font, 22: stream('100 0 0 0 100 80 d1 0 0 100 80 re f'), 23: toUnicode({ a: 'i', b: 'M', c: 'n' }) });
    await expectCovered(bytes, 'MnM', 60, 85);
  });

  it('is exact in right-to-left text', async () => {
    // "shalom olam", drawn from the left: olam comes first.
    const drawn = [...'םלוע םולש'];
    const bytes = pdf('BT /F3 10 Tf 50 100 Td (abcdefghi) Tj ET', { 10: toUnicode(Object.fromEntries(drawn.map((letter, i) => ['abcdefghi'[i], letter]))) });
    await expectCovered(bytes, 'שלום', 50 + 5 * 6, 50 + 9 * 6);
  });

  it('is exact on a page that is turned', async () => {
    const [[area] = []] = await findInPdf(pdf(`BT /F1 10 Tf 40 100 Td ${LINE} ET`, {}, '/Rotate 90'), 'Smith');
    expect(area!.x).toBeLessThan(98);
    expect(area!.x + area!.w).toBeGreaterThan(108);
    expect(area!.y).toBeCloseTo(40 + width(BEFORE, 10) - INTO_SPACE, 0);
    expect(area!.y + area!.h).toBeCloseTo(40 + width(`${BEFORE}Smith`, 10) + 3.5, 0);
  });

  it('is exact in vertical text', async () => {
    const font = '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UTF16-V /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 >>] >>';
    const text = Buffer.from('東京都千代田区丸の内', 'utf16le').swap16().toString('hex');
    const [[area] = []] = await findInPdf(pdf(`BT /F4 15 Tf 300 180 Td <${text}> Tj ET`, { 21: font }), '千代田区');
    expect(area!.x).toBeLessThan(300 - 7);
    expect(area!.x + area!.w).toBeGreaterThan(300 + 7);
    expect(area!.y).toBeCloseTo(20 + 3 * 15 - 0.35 * 15, 0);
    expect(area!.y + area!.h).toBeCloseTo(20 + 7 * 15 + 0.35 * 15, 0);
  });

  it('is the whole line if the order of the letters is not clear', async () => {
    // A number between two Hebrew words.
    const drawn = [...'םלוע 12 םולש'];
    const bytes = pdf('BT /F3 10 Tf 50 100 Td (abcdefghijkl) Tj ET', { 10: toUnicode(Object.fromEntries(drawn.map((letter, i) => ['abcdefghijkl'[i], letter]))) });
    await expectCovered(bytes, 'שלום', 50, 50 + 12 * 6);
  });
});

describe('finding a word on a page', () => {
  it('joins parts of a word and of a line, and gives one area for each line', async () => {
    const matches = await findInPdf(pdf(`BT /F1 10 Tf 40 150 Td (Patient ) Tj /F2 10 Tf (J) Tj /F1 10 Tf (ohn ) Tj /F2 10 Tf (Smith) Tj /F1 10 Tf ( was seen.) Tj
      0 -14 Td (Referred to John) Tj 0 -14 Td (Smith for review by John Johannes-) Tj 0 -14 Td (son.) Tj ET`), 'John Smith', { wholeWord: true });
    expect(matches.map((areas) => areas.length)).toEqual([1, 2]);
    expect(await findInPdf(pdf('BT /F1 10 Tf 40 150 Td (Conan O\\222Brien Johannes-) Tj 0 -14 Td (son.) Tj ET', { 7: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>' }), "O'Brien Johannesson")).toHaveLength(1);
  });

  it('joins parts of a sideways word in two fonts', async () => {
    const bytes = pdf(`BT /F2 14 Tf 0 1 -1 0 100 50 Tm (J) Tj /F1 14 Tf 0 1 -1 0 100 ${50 + 0.556 * 14} Tm (ohnson) Tj ET`);
    expect((await findInPdf(bytes, 'Johnson')).map((areas) => areas.length)).toEqual([1]);
  });

  it('keeps the entries of a table apart, and letters that overlap together', async () => {
    const bytes = pdf('BT /F1 10 Tf 40 150 Td (20) Tj 40 0 Td (26) Tj ET BT /F1 10 Tf 40 100 Td (2) Tj 3 0 Td (0) Tj 3 0 Td (2) Tj 3 0 Td (6) Tj 3 0 Td (May) Tj ET');
    const [[area] = [], ...others] = await findInPdf(bytes, '2026', { wholeWord: true });
    expect(area!.y).toBeGreaterThan(80);
    expect(others).toEqual([]);
  });

  it('finds accents that the file stores as characters of their own', async () => {
    const bytes = pdf('BT /F3 10 Tf 50 100 Td (Jose) Tj ET', { 10: toUnicode({ e: 'e\u0301' }) });
    expect(await findInPdf(bytes, 'José', { caseSensitive: true, wholeWord: true })).toHaveLength(1);
  });
});

describe('finding a word in annotations', () => {
  const RECT = '/Rect [100 120 300 140]';
  const COVERED = { x: 100, y: 60, w: 200, h: 20 };
  const withAnnotation = (annotation: string, extra: Record<number, string> = {}) => pdf('BT /F1 10 Tf 40 180 Td (Text) Tj ET', { 30: `<< /Type /Annot ${RECT} ${annotation} >>`, ...extra }, '/Annots [30 0 R 31 0 R 32 0 R]');
  const appearance = (text: string) => ({ 33: stream(`BT /F1 10 Tf 2 6 Td (${text}) Tj ET`, '/Type /XObject /Subtype /Form /BBox [0 0 200 20] /Resources 5 0 R') });

  it.each([
    ['value of a form field', '/Subtype /Widget /FT /Tx /T (a) /V (John Smith)'],
    ['value of a hidden form field', '/Subtype /Widget /FT /Tx /T (a) /V (John Smith) /F 2'],
    ['choice in a form field', '/Subtype /Widget /FT /Ch /T (a) /Opt [(Jane Doe) [(2) (John Smith)]]'],
    ['tooltip of a form field', '/Subtype /Widget /FT /Tx /T (a) /TU (Address of John Smith)'],
    ['note', '/Subtype /Highlight /QuadPoints [100 140 300 140 100 120 300 120] /Contents (Ask John Smith)'],
    ['address of a link', '/Subtype /Link /A << /S /URI /URI (https://example.com/search?q=John%20Smith) >>'],
    ['name of a pinned file', '/Subtype /FileAttachment /FS << /Type /Filespec /F (john smith.txt) >>'],
  ])('covers the annotation for a word in the %s', async (_, annotation) => {
    expect(await findInPdf(withAnnotation(annotation), 'John Smith')).toEqual([[COVERED]]);
  });

  it('counts a note and its pop-up window once', async () => {
    const bytes = withAnnotation('/Subtype /Text /Contents (John Smith) /Popup 31 0 R', { 31: '<< /Type /Annot /Subtype /Popup /Rect [400 20 500 80] /Parent 30 0 R >>' });
    expect(await findInPdf(bytes, 'John Smith')).toHaveLength(1);
  });

  it('covers only the word where the annotation shows it', async () => {
    const left = 102 + width('Seen by ', 10);
    for (const annotation of ['/Subtype /Stamp /AP << /N 33 0 R >>', '/Subtype /Widget /FT /Tx /T (a) /V (Seen by John Smith today) /AP << /N 33 0 R >>']) {
      const matches = await findInPdf(withAnnotation(annotation, appearance('Seen by John Smith today')), 'John Smith');
      expect(matches.map((areas) => areas.length)).toEqual([1]);
      const { x, y, w, h } = matches[0]![0]!;
      expect(x).toBeCloseTo(left - INTO_SPACE, 0);
      expect(x + w).toBeCloseTo(left + width('John Smith', 10) + INTO_SPACE, 0);
      expect(y).toBeGreaterThan(60);
      expect(y + h).toBeLessThan(80);
    }
  });
});
