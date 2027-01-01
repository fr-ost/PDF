/** Watermarks and page numbers with letters that the standard fonts do not have. */
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFRawStream } from '@cantoo/pdf-lib';
import type { PageNumberOptions } from '../../src/pdf/engines/pageNumbers';
import type { WatermarkOptions } from '../../src/pdf/engines/watermark';
import { printable, unwritable, type LetterPicture } from '../../src/pdf/stampText';
import { BUNDLED_FACES } from '../../src/pdf/text/bundled';
import { TrueTypeFont } from '../../src/pdf/text/trueType';
import { makePng, makeTextPdf, source } from '../helpers/fixtures';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';
import { addPageNumbers, addWatermark } from '../helpers/stamps';
import { loadFontFile } from '../helpers/textEngine';

const mark = (text: string, options: Partial<WatermarkOptions> = {}): WatermarkOptions => ({
  type: 'text', text, font: 'Helvetica', bold: false, italic: false, fontSize: 40, color: '#ff0000', imageScale: 0.3, opacity: 1, rotation: 0, position: 'center', layer: 'over', margin: 24, pages: [0], ...options,
});
const numbered = (prefix: PageNumberOptions['prefix'], suffix: PageNumberOptions['suffix'], options: Partial<PageNumberOptions> = {}): PageNumberOptions => ({
  position: 'bottom-left', margin: 30, startNumber: 1, format: 'n', prefix, suffix, font: 'Helvetica', bold: false, fontSize: 20, color: '#000000', pages: [0, 1], ...options,
});

const input = async (pages = 1) => source(await makeTextPdf({ pages }));
/** What was added to a page: its texts with their places. */
async function added(bytes: Uint8Array, pageNumber = 1) {
  const pdf = await openWithPdfjs(bytes);
  const { items } = await (await pdf.getPage(pageNumber)).getTextContent();
  await pdf.loadingTask.destroy();
  return items.flatMap((item) => ('str' in item && item.str.trim() && !/^(Page|Marker-)/.test(item.str) ? [{ text: item.str, x: item.transform[4] as number, y: item.transform[5] as number, width: item.width }] : []));
}
const count = async (bytes: Uint8Array, matches: (dict: string) => boolean): Promise<number> =>
  (await PDFDocument.load(bytes)).context.enumerateIndirectObjects().filter(([, object]) => matches(String(object instanceof PDFRawStream ? object.dict : object))).length;
const fontFiles = (bytes: Uint8Array): Promise<number> => count(bytes, (dict) => dict.includes('/FontFile2'));
const pictures = (bytes: Uint8Array): Promise<number> => count(bytes, (dict) => dict.includes('/Subtype /Image') && !dict.includes('/ColorSpace /DeviceGray'));

describe('letters of watermarks and page numbers', () => {
  it('are all in the fonts they are written with', async () => {
    const letters = Array.from({ length: 0xffff }, (_, i) => String.fromCharCode(i + 1)).filter((char) => !/\s|[\ud800-\udfff]/.test(char) && printable(char) === char && unwritable(char).length === 0);
    expect(letters.length).toBeGreaterThan(1000);
    for (const { file, family } of BUNDLED_FACES) {
      if (!['Arimo', 'Tinos', 'Cousine'].includes(family)) continue;
      const font = TrueTypeFont.parse(await loadFontFile(file))!;
      expect(letters.filter((char) => !/[ -~\u00a0-\u00ff]/.test(char) && !font.glyphForUnicode(char.normalize('NFC').codePointAt(0)!)), file).toEqual([]);
    }
  });

  it('are recognised in every European language, and others are not', () => {
    for (const text of ['Zażółć gęślą jaźń', 'Договор № 5', 'Їжак', 'Αθήνα', 'Trần Thị Ánh', 'İstanbul ğ', 'Ștefan', 'cafe\u0301', '5 € – “ok”…']) expect(unwritable(text), text).toEqual([]);
    expect(unwritable('Copy 保密 保')).toEqual(['保', '密']);
    expect(unwritable('গোপনীয়').length).toBeGreaterThan(0);
  });
});

describe('a watermark', () => {
  it.each([['Helvetica', 'ЧЕРНОВИК – łąka'], ['Times', 'Πρόχειρο'], ['Courier', 'Bản nháp'], ['Helvetica', 'cafe\u0301 Ж']] as const)('is written in %s: “%s”', async (font, text) => {
    const out = await addWatermark(await input(), mark(text, { font, bold: true }));
    const [found, ...others] = await added(out);
    expect(others).toEqual([]);
    expect(found!.text).toBe(text.normalize('NFC'));
    // In the middle of the page.
    expect(found!.x + found!.width / 2).toBeCloseTo(595.28 / 2, 0);
    expect(await fontFiles(out)).toBe(1);
    const page = await renderPage(out);
    let red = 0;
    for (let x = Math.ceil(found!.x); x < found!.x + found!.width; x++) for (let y = 390; y < 435; y++) if (page.pixel(x, y)[1]! < 90) red++;
    expect(red).toBeGreaterThan(500);
  });

  it('only brings a font along if it needs one', async () => {
    expect(await fontFiles(await addWatermark(await input(), mark('Café – 5 €')))).toBe(0);
  });

  it('has each of its letters once, however often it is repeated', async () => {
    const out = await addWatermark(await input(3), mark('ЧЕРНОВИК', { position: 'tile', pages: [0, 1, 2] }));
    expect(await fontFiles(out)).toBe(1);
    expect((await added(out, 3)).length).toBeGreaterThan(5);
    expect(out.length - (await makeTextPdf({ pages: 3 })).length).toBeLessThan(25_000);
  });
});

/** A red box in place of letters: 2 em wide, from 0.3 em below the baseline to 0.9 em above it, and 0.1 em more on the left and on the right. */
const box = (): LetterPicture => ({
  bytes: makePng(220, 120, (c) => { c.fillStyle = '#ff0000'; c.fillRect(0, 0, 220, 120); }),
  advance: 2, left: -0.1, width: 2.2, height: 1.2, depth: 0.3,
});
/** The edges of what is red on a page, in points from the top left. */
async function redArea(bytes: Uint8Array, pageNumber = 1): Promise<number[]> {
  const page = await renderPage(bytes, pageNumber);
  const found: [number, number][] = [];
  for (let x = 0; x < page.width; x++) for (let y = 0; y < page.height; y++) if (page.pixel(x, y)[0]! > 200 && page.pixel(x, y)[1]! < 90) found.push([x, y]);
  const [xs, ys] = [found.map(([x]) => x), found.map(([, y]) => y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1];
}

describe('letters that no font has', () => {
  it('are printed as a picture in a watermark', async () => {
    const out = await addWatermark(await input(2), mark('保密', { picture: box(), pages: [0, 1], position: 'top-left', fontSize: 50, margin: 40 }));
    expect(await pictures(out)).toBe(1);
    expect(await added(out)).toEqual([]);
    // As wide as its letters, and on the baseline that other letters would have.
    const baseline = 40 + 50 * 0.718;
    for (const pageNumber of [1, 2]) {
      const area = await redArea(out, pageNumber);
      [40 - 5, baseline - 45, 40 + 105, baseline + 15].forEach((edge, i) => expect(Math.abs(area[i]! - edge)).toBeLessThanOrEqual(1.5));
    }
  });

  it('turn with the watermark', async () => {
    const [x0, y0, x1, y1] = (await redArea(await addWatermark(await input(), mark('保密', { picture: box(), rotation: 90, fontSize: 50 })))) as [number, number, number, number];
    expect(x1 - x0).toBeCloseTo(60, -1);
    expect(y1 - y0).toBeCloseTo(110, -1);
  });

  it('stand around the number of a page', async () => {
    const out = await addPageNumbers(await input(12), numbered(box(), box(), { pages: Array.from({ length: 12 }, (_, i) => i), position: 'bottom-right' }));
    expect(await pictures(out)).toBe(2);
    for (const [pageNumber, text] of [[1, '1'], [12, '12']] as const) {
      const [number, ...others] = await added(out, pageNumber);
      expect(others).toEqual([]);
      expect(number!.text).toBe(text);
      // Both boxes are 40 pt wide, and the last one ends at the margin.
      const right = 595.28 - 30;
      expect(number!.x + number!.width).toBeCloseTo(right - 40, 1);
      const [x0, , x1] = await redArea(out, pageNumber);
      expect(Math.abs(x0! - (number!.x - 42))).toBeLessThanOrEqual(1.5);
      expect(Math.abs(x1! - (right + 2))).toBeLessThanOrEqual(1.5);
    }
  });
});

describe('page numbers', () => {
  it('have prefixes and suffixes in other languages', async () => {
    const out = await addPageNumbers(await input(2), numbered('Страница ', ' łącznie'));
    expect((await added(out, 2)).map(({ text }) => text)).toEqual(['Страница 2 łącznie']);
    expect((await extractText(out))[0]).toContain('Страница 1 łącznie');
    expect(await fontFiles(out)).toBe(1);
  });
});
