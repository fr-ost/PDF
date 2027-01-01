/** Page numbers and watermarks on pages that are put together in unusual ways. */
import { describe, expect, it } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import type { PageNumberOptions } from '../../src/pdf/engines/pageNumbers';
import type { WatermarkOptions } from '../../src/pdf/engines/watermark';
import { makePng, makeTextPdf, source } from '../helpers/fixtures';
import { objectPdf, stream } from '../helpers/objectPdf';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';
import { addPageNumbers, addWatermark } from '../helpers/stamps';

const all = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
const numbers = (count: number): PageNumberOptions => ({ position: 'bottom-center', margin: 20, startNumber: 1, format: 'page-n', prefix: '', suffix: '', font: 'Helvetica', bold: false, fontSize: 12, color: '#000000', pages: all(count) });
const tiles = (count: number, fontSize = 48): WatermarkOptions => ({ type: 'text', text: 'DRAFT', font: 'Helvetica', bold: true, italic: false, fontSize, color: '#ff0000', imageScale: 0.1, opacity: 0.2, rotation: 45, position: 'tile', layer: 'over', margin: 24, pages: all(count) });

/** A PDF from the dictionaries of its pages. Object 6 has the resources, 7 and later the instructions. */
const pdf = (pages: string[], objects: Record<number, string>, group = '') => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: `<< /Type /Pages /Kids [${pages.map((page) => (/^\d+ 0 R$/.test(page) ? page : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ${page} >>`)).join(' ')}] /Count ${pages.length} ${group} >>`,
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  6: '<< /Font << /F1 5 0 R >> >>',
  ...objects,
});
const TEXT = 'BT /F1 12 Tf 50 700 Td (Body) Tj ET';

/** The texts of a page with their position and size in printed points from the bottom left. */
async function textsOf(bytes: Uint8Array, pageNumber = 1) {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const { items } = await page.getTextContent();
  const unit = page.userUnit;
  await doc.loadingTask.destroy();
  return items.flatMap((item) => {
    if (!('str' in item) || !item.str.trim()) return [];
    const [a, b, , , x, y] = item.transform as number[];
    return [{ text: item.str, size: Math.hypot(a!, b!) * unit, x: x! * unit, y: y! * unit, width: item.width * unit }];
  });
}

describe('pages that share objects', () => {
  it.each([
    ['the list of their instructions', ['/Resources 6 0 R /Contents 7 0 R', '/Resources 6 0 R /Contents 7 0 R'], { 7: '[8 0 R]', 8: stream(TEXT) }],
    ['the whole page', ['3 0 R', '3 0 R'], { 3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources 6 0 R /Contents 8 0 R >>', 8: stream(TEXT) }],
  ])('get only their own number if they share %s', async (_, pages, objects) => {
    const input = pdf(pages, objects);
    expect(await extractText(input)).toEqual(['Body', 'Body']);
    expect((await extractText(await addPageNumbers(source(input), numbers(2)))).map((text) => text.replace(/\s+/g, ' '))).toEqual(['Body Page 1', 'Body Page 2']);
  });

  it.each([
    ['a list of all resources', { page: '/Resources 6 0 R' }],
    ['the resources of their group', { group: '/Resources 6 0 R' }],
    ['a list of pictures', { page: '/Resources << /Font << /F1 5 0 R >> /XObject 9 0 R >>' }],
  ])('do not grow more than others if they share %s', async (_, shared: { page?: string; group?: string }) => {
    const growth = async ({ page = '', group = '' }) => {
      const contents = Object.fromEntries(all(100).map((i) => [i + 10, stream(TEXT.replace('Body', `Invoice ${i}`))]));
      const input = pdf(all(100).map((i) => `${page} /Contents ${i + 10} 0 R`), {
        ...contents,
        6: '<< /Font << /F1 5 0 R >> /XObject 9 0 R >>',
        9: `<< ${all(100).map((i) => `/Picture${i} 8 0 R`).join(' ')} >>`,
        8: stream('', '/Type /XObject /Subtype /Form /BBox [0 0 1 1]'),
      }, group);
      return (await addWatermark(source(input), tiles(100))).length - input.length;
    };
    expect(await growth(shared)).toBeLessThan((await growth({ page: '/Resources << /Font << /F1 5 0 R >> >>' })) * 1.1);
  });

  it('name each font, picture and opacity once, however often it is repeated', async () => {
    const input = await makeTextPdf({ pages: 2 });
    const named = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPages().map(({ node }) => {
      const { Font, XObject, ExtGState } = node.normalizedEntries();
      return [Font, XObject, ExtGState].map((names) => names.keys().length);
    });
    const [[fonts]] = (await named(input)) as [[number]];
    const image = { kind: 'png', bytes: makePng(20, 10, (c) => c.fillRect(0, 0, 20, 10)) } as const;
    expect(await named(await addWatermark(source(input), tiles(2)))).toEqual([[fonts + 1, 0, 1], [fonts + 1, 0, 1]]);
    expect(await named(await addWatermark(source(input), { ...tiles(2), type: 'image', image }))).toEqual([[fonts, 1, 1], [fonts, 1, 1]]);
  });
});

describe('pages that do not tidy up after themselves', () => {
  it.each([
    ['leave “q” open', 'q 0.1 0 0 0.1 0 0 cm q BT /F1 120 Tf 500 7000 Td (Body) Tj ET'],
    ['close “Q” too often and turn the page upside down', `q ${TEXT} Q Q Q 0.1 0 0 -0.1 0 842 cm`],
    ['never end their text', '2 0 0 2 0 0 cm q BT /F1 12 Tf 50 300 Td (Body) Tj'],
  ])('get their number in the right place if they %s', async (_, content) => {
    const input = pdf(['/Resources 6 0 R /Contents 7 0 R'], { 7: stream(content) });
    for (const options of [numbers(1), { ...numbers(1), position: 'top-right' } as const]) {
      const label = (await textsOf(await addPageNumbers(source(input), options))).find(({ text }) => text === 'Page 1')!;
      const expected = (await textsOf(await addPageNumbers(source(pdf(['/Resources 6 0 R /Contents 7 0 R'], { 7: stream(TEXT) })), options))).find(({ text }) => text === 'Page 1')!;
      for (const key of ['x', 'y', 'size', 'width'] as const) expect(label[key]).toBeCloseTo(expected[key], 1);
    }
  });

  it('look the same as before', async () => {
    const input = pdf(['/Resources 6 0 R /Contents 7 0 R'], { 7: stream('q 1 0 0 rg 100 100 200 200 re f Q Q 0.5 0 0 0.5 0 0 cm 0 0 1 rg 800 800 200 200 re f') });
    const page = await renderPage(await addPageNumbers(source(input), numbers(1)));
    expect(page.pixel(200, 600)).toEqual([255, 0, 0]);
    expect(page.pixel(450, 350)).toEqual([0, 0, 255]);
  });
});

describe('pages with parts of the wrong kind, which viewers ignore,', () => {
  it.each([
    ['resources', '/Resources 7 0 R /Contents 7 0 R'],
    ['fonts', '/Resources << /Font 7 0 R >> /Contents 7 0 R'],
    ['pictures', '/Resources << /Font << /F1 5 0 R >> /XObject [] /ExtGState (none) >> /Contents 7 0 R'],
    ['notes', '/Resources 6 0 R /Contents 7 0 R /Annots << >>'],
    ['instructions', '/Resources 6 0 R /Contents << >>'],
  ])('get their number too: %s', async (_, page) => {
    const input = pdf([page], { 7: stream('0 0 1 rg 0 0 10 10 re f') });
    expect(await extractText(await addPageNumbers(source(input), numbers(1)))).toEqual(['Page 1']);
  });

  it('get it if the resources of their group are of the wrong kind', async () => {
    const input = pdf(['/Contents 7 0 R'], { 7: stream('0 0 1 rg 0 0 10 10 re f') }, '/Resources 7 0 R');
    expect(await extractText(await addPageNumbers(source(input), numbers(1)))).toEqual(['Page 1']);
  });
});

describe('pages measured in larger units', () => {
  // 8.5 × 11 inches in units of five points.
  const letter = pdf(['/MediaBox [0 0 122.4 158.4] /UserUnit 5 /Resources 6 0 R /Contents 7 0 R'], { 7: stream('') });

  it('get numbers in the printed size, as in the preview', async () => {
    const [label] = await textsOf(await addPageNumbers(source(letter), numbers(1)));
    expect(label!.size).toBeCloseTo(12, 1);
    expect(label!.x + label!.width / 2).toBeCloseTo(306, 0);
    expect(label!.y).toBeCloseTo(20 + 12 * 0.2, 0);
  });

  it('get watermarks in the printed size', async () => {
    const [text] = await textsOf(await addWatermark(source(letter), { ...tiles(1), position: 'center', rotation: 0 }));
    expect(text!.size).toBeCloseTo(48, 1);
    expect(text!.x + text!.width / 2).toBeCloseTo(306, 0);
  });
});

describe('large sheets', () => {
  it('are tiled up to the top, also with small text', async () => {
    const input = pdf(['/MediaBox [0 0 1684 2384] /Resources 6 0 R /Contents 7 0 R'], { 7: stream('') });
    const texts = await textsOf(await addWatermark(source(input), tiles(1, 14)));
    expect(Math.max(...texts.map(({ y }) => y))).toBeGreaterThan(2284);
    expect(Math.max(...texts.map(({ x }) => x))).toBeGreaterThan(1584);
    expect(texts.length).toBeLessThan(600);
  });
});
