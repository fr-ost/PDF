import { addFiles, downloadResult, expect, openTool, pdfFile, runPrimary, test, type FileSpec } from './fixtures';
import { makePng, makeTextPdf } from '../helpers/fixtures';
import { pageInfo, renderPage } from '../helpers/pdfjs';
import { animatedPng, interlacedPng, withPngOrientation } from '../helpers/png';

const picture = (width: number, height: number, color = '#cc2222') => makePng(width, height, (c) => {
  c.fillStyle = color;
  c.fillRect(0, 0, width, height);
});
const png = (name: string, bytes: Uint8Array): FileSpec => ({ name, mimeType: 'image/png', buffer: Buffer.from(bytes) });
const [RED, BLUE, YELLOW] = [[220, 40, 40], [40, 60, 200], [240, 200, 40]] as [number, number, number][];

test.describe('unusual pictures', () => {
  test('several animated PNG files become one PDF', async ({ app }) => {
    await openTool(app, 'images-to-pdf');
    await addFiles(app, [png('one.png', animatedPng(picture(120, 80))), png('two.png', animatedPng(picture(120, 80, '#2222cc'))), png('plain.png', picture(120, 80))]);
    await expect(app.getByTestId('file-tile')).toHaveCount(3);
    await runPrimary(app);
    const pdf = (await downloadResult(app)).bytes;
    const [red, , blue] = (await renderPage(pdf, 2)).pixel(421, 298);
    expect(blue).toBeGreaterThan(180);
    expect(red).toBeLessThan(60);
    expect(await pageInfo(pdf)).toHaveLength(3);
  });

  test('a PNG file with an orientation is turned as in its thumbnail', async ({ app }) => {
    await openTool(app, 'images-to-pdf');
    await addFiles(app, [png('upright.png', withPngOrientation(picture(120, 80), 6))]);
    await app.getByLabel('Page size').selectOption('fit');
    await app.getByLabel('Margins').selectOption('none');
    await runPrimary(app);
    const [page] = await pageInfo((await downloadResult(app)).bytes);
    expect(page).toMatchObject({ width: 60, height: 90 }); // 80 × 120 pixels at 96 DPI
  });

  test('interlaced PNG files keep their colours', async ({ app }) => {
    await openTool(app, 'images-to-pdf');
    await addFiles(app, [png('interlaced.png', interlacedPng(64, (x, y) => (y < 32 ? RED! : x < 32 ? BLUE! : YELLOW!)))]);
    await app.getByLabel('Page size').selectOption('fit');
    await app.getByLabel('Margins').selectOption('none');
    await runPrimary(app);
    const page = await renderPage((await downloadResult(app)).bytes, 1, 4 / 3);
    for (const [x, y, color] of [[10, 10, RED], [50, 20, RED], [10, 50, BLUE], [50, 50, YELLOW]] as const) {
      const shown = page.pixel(x * 0.75, y * 0.75);
      expect(Math.max(...shown.map((value, i) => Math.abs(value - color![i]!))), `pixel ${x},${y}: ${shown}`).toBeLessThan(4);
    }
  });

  test('an animated PNG file works as a watermark', async ({ app }) => {
    await openTool(app, 'watermark');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 1 }))]);
    await app.getByRole('radio', { name: 'Image' }).click();
    await app.getByLabel('Choose watermark image').setInputFiles(png('logo.png', animatedPng(picture(120, 80))));
    await runPrimary(app);
    await expect(app.getByTestId('result-panel')).toBeVisible({ timeout: 10_000 });
  });
});
