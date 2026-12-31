import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';
import { extractText } from '../helpers/pdfjs';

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
