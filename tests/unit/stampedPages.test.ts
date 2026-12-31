/** Page numbers and watermarks on pages that are put together in unusual ways. */
import { describe, expect, it } from 'vitest';
import { addPageNumbers, type PageNumberOptions } from '../../src/pdf/engines/pageNumbers';
import { addWatermark, type WatermarkOptions } from '../../src/pdf/engines/watermark';
import { source } from '../helpers/fixtures';
import { objectPdf, stream } from '../helpers/objectPdf';
import { extractText } from '../helpers/pdfjs';

const all = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
const numbers = (count: number): PageNumberOptions => ({ position: 'bottom-center', margin: 20, startNumber: 1, format: 'page-n', prefix: '', suffix: '', font: 'Helvetica', bold: false, fontSize: 12, color: '#000000', pages: all(count) });
const tiles = (count: number): WatermarkOptions => ({ type: 'text', text: 'DRAFT', font: 'Helvetica', bold: true, italic: false, fontSize: 48, color: '#ff0000', imageScale: 0.1, opacity: 0.2, rotation: 45, position: 'tile', layer: 'over', margin: 24, pages: all(count) });

/** A PDF from the dictionaries of its pages. Object 6 has the resources, 7 and later the instructions. */
const pdf = (pages: string[], objects: Record<number, string>, group = '') => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: `<< /Type /Pages /Kids [${pages.map((page) => (/^\d+ 0 R$/.test(page) ? page : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] ${page} >>`)).join(' ')}] /Count ${pages.length} ${group} >>`,
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  6: '<< /Font << /F1 5 0 R >> >>',
  ...objects,
});
const TEXT = 'BT /F1 12 Tf 50 700 Td (Body) Tj ET';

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
});
