import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';
import { extractText, renderPage } from '../helpers/pdfjs';

/** The edges of everything reddish on the first page, in points from the top left. */
async function redArea(bytes: Uint8Array): Promise<number[]> {
  const page = await renderPage(bytes, 1);
  let [x0, y0, x1, y1] = [Infinity, Infinity, 0, 0];
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < page.width; x++) {
      const [r, g] = page.pixel(x, y);
      if (r - g > 60) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x + 1), Math.max(y1, y + 1)];
    }
  }
  return [x0, y0, x1, y1];
}

test.describe('watermark and page numbers', () => {
  test('watermark adds text to selected pages', async ({ app, errors }) => {
    await openTool(app, 'watermark');
    await addFiles(app, [pdfFile('memo.pdf', await makeTextPdf({ pages: 3 }))]);
    await app.getByLabel('Text', { exact: true }).fill('DRAFT COPY');
    await app.getByRole('radio', { name: 'Select pages' }).click();
    await app.getByRole('textbox', { name: 'Pages' }).fill('1, 3');
    await runPrimary(app);
    const out = await downloadResult(app);
    const text = await extractText(out.bytes);
    expect(text[0]).toContain('DRAFT COPY');
    expect(text[1]).not.toContain('DRAFT COPY');
    expect(text[2]).toContain('DRAFT COPY');
    expectNoErrors(errors);
  });

  test('a watermark has letters of any language', async ({ app, errors }) => {
    const note = app.getByText('added as a picture');
    await openTool(app, 'watermark');
    await addFiles(app, [pdfFile('memo.pdf', await makeTextPdf({ pages: 1 }))]);
    await app.getByLabel('Text', { exact: true }).fill('ЧЕРНОВИК – łąka');
    await expect(note).toHaveCount(0);
    await runPrimary(app);
    expect((await extractText((await downloadResult(app)).bytes))[0]).toContain('ЧЕРНОВИК – łąka');
    await app.getByRole('button', { name: 'Back to options' }).click();

    // No included font has these. What the preview shows gets into the file.
    await app.getByLabel('Text', { exact: true }).fill('গোপনীয় 保密');
    await expect(note).toBeVisible();
    await app.getByRole('slider', { name: 'Rotation' }).fill('0');
    await app.getByRole('slider', { name: 'Opacity' }).fill('1');
    await app.getByLabel('top left').click();
    const picture = app.locator('svg image');
    await expect(picture).toHaveAttribute('x', /^3\d\./);
    const [x, y, width, height] = await picture.evaluate((image) => ['x', 'y', 'width', 'height'].map((name) => Number(image.getAttribute(name))));
    await runPrimary(app);
    const { bytes } = await downloadResult(app);
    expect((await extractText(bytes))[0]).not.toMatch(/[?保]/);
    const area = await redArea(bytes);
    [x!, y!, x! + width!, y! + height!].forEach((edge, i) => expect(Math.abs(area[i]! - edge), `edge ${i}: ${area.join(' ')}`).toBeLessThan(6));
    expectNoErrors(errors);
  });

  test('page numbers have words of any language around them', async ({ app, errors }) => {
    await openTool(app, 'page-numbers');
    await addFiles(app, [pdfFile('paper.pdf', await makeTextPdf({ pages: 2 }))]);
    await app.getByLabel('Prefix').fill('Страница ');
    await expect(app.getByText('Example: “Страница 1”')).toBeVisible();
    await runPrimary(app);
    expect((await extractText((await downloadResult(app)).bytes))[1]).toContain('Страница 2');
    await app.getByRole('button', { name: 'Back to options' }).click();
    await app.getByLabel('Prefix').fill('第 ');
    await app.getByLabel('Suffix').fill(' 页');
    await expect(app.getByText('added as a picture')).toBeVisible();
    await expect(app.locator('svg image')).toHaveCount(2);
    await runPrimary(app);
    const [, text] = await extractText((await downloadResult(app)).bytes);
    expect(text).toMatch(/\b2\b/);
    expect(text).not.toContain('?');
    expectNoErrors(errors);
  });

  test('page numbers skip the first page and use a custom format', async ({ app, errors }) => {
    await openTool(app, 'page-numbers');
    await addFiles(app, [pdfFile('thesis.pdf', await makeTextPdf({ pages: 4 }))]);
    await app.getByLabel('Format').selectOption('page-n-of-total');
    await app.getByRole('radio', { name: 'Skip first' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    const text = await extractText(out.bytes);
    expect(text[0]).not.toContain('of 3');
    expect(text[1]).toContain('Page 1 of 3');
    expect(text[3]).toContain('Page 3 of 3');
    expectNoErrors(errors);
  });
});
