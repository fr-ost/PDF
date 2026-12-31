/** Pictures of pages. */
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { renderPageToCanvas } from '@/pdf/renderers/render';
import { openWithPdfjs } from '../helpers/pdfjs';
import { helvetica, rawPdf } from '../helpers/rawPdf';

async function picture(content: string): Promise<Uint8ClampedArray> {
  const document = await openWithPdfjs(await (await rawPdf((c) => [{ content, resources: { Font: { F1: helvetica(c) } }, mediaBox: [0, 0, 200, 100] }])).save());
  const canvas = createCanvas(1, 1);
  await renderPageToCanvas(await document.getPage(1), 2, { canvas: canvas as unknown as HTMLCanvasElement });
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  await document.loadingTask.destroy();
  return data;
}

const largestDifference = (a: Uint8ClampedArray, b: Uint8ClampedArray): number => a.reduce((largest, value, i) => Math.max(largest, Math.abs(value - b[i]!)), 0);

describe('pictures of pages', () => {
  it('do not depend on rounding errors where a line of text is exactly between two pixels', async () => {
    // Chrome multiplies the transforms of a page in different ways, depending on when PDF.js pauses.
    const text = 'BT /F1 14 Tf 20 40.25 Td (Between two pixels) Tj ET';
    const [exact, above, below] = await Promise.all([picture(text), picture(`1 0 0 1 0 0.0001 cm ${text}`), picture(`1 0 0 1 0 -0.0001 cm ${text}`)]);
    expect(exact.some((value) => value < 100)).toBe(true);
    expect(largestDifference(exact, above)).toBeLessThan(4);
    expect(largestDifference(exact, below)).toBeLessThan(4);
  });
});
