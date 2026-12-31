import type { Page } from '@playwright/test';
import { PDFDocument, StandardFonts, type PDFFont } from '@cantoo/pdf-lib';
import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test } from './fixtures';
import { extractText, renderPage } from '../helpers/pdfjs';

/** One page of 400 × 300 points for each text, with the text at 30, 100 from the top left. */
async function letter(...texts: string[]): Promise<{ doc: PDFDocument; font: PDFFont }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of texts) doc.addPage([400, 300]).drawText(text, { x: 30, y: 200, size: 12, font });
  return { doc, font };
}

async function openForRedaction(app: Page, doc: PDFDocument): Promise<void> {
  await openTool(app, 'redact');
  await addFiles(app, [pdfFile('letter.pdf', await doc.save())]);
  await expect(app.getByTestId('redact-overlay')).toBeVisible();
}

async function search(app: Page, word: string, result: string): Promise<void> {
  await app.getByLabel('Find text to redact').fill(word);
  await app.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(app.getByTestId('search-results')).toContainText(result);
}

async function redact(app: Page): Promise<void> {
  await runPrimary(app);
  await app.getByRole('dialog').getByRole('button', { name: 'Redact' }).click();
  await expect(app.getByTestId('result-panel')).toBeVisible({ timeout: 60_000 });
}

test.describe('searching for text to redact', () => {
  test('a word after a dotted line is blacked out completely, and only the word', async ({ app, errors }) => {
    const before = 'Patient .................................................. ';
    const { doc, font } = await letter(`${before}Smith, born 1980`);
    await openForRedaction(app, doc);
    await search(app, 'Smith', '1 match on 1 page');
    await app.getByRole('button', { name: 'Mark all' }).click();
    await redact(app);
    const { bytes } = await downloadResult(app);
    const page = await renderPage(bytes, 1, 2);
    const brightest = (from: number, to: number) => {
      let value = 0;
      for (let x = from; x <= to; x += 0.5) for (let y = 92; y <= 100; y++) value = Math.max(value, ...page.pixel(x, y));
      return value;
    };
    const left = 30 + font.widthOfTextAtSize(before, 12);
    const right = left + font.widthOfTextAtSize('Smith', 12);
    expect(brightest(left, right)).toBeLessThan(60);
    expect(brightest(left - 16, left - 8)).toBeGreaterThan(200);
    expect(brightest(right + 8, right + 16)).toBeGreaterThan(200);
    expect((await extractText(bytes)).join()).not.toContain('Smith');
    expectNoErrors(errors);
  });

  test('names in filled-in form fields are found', async ({ app }) => {
    const { doc } = await letter('Contact: Jane Roe', 'Name:');
    const field = doc.getForm().createTextField('name');
    field.setText('Jane Roe');
    field.addToPage(doc.getPage(1), { x: 80, y: 192, width: 200, height: 24 });
    await openForRedaction(app, doc);
    await search(app, 'Jane Roe', '2 matches on 2 pages');
  });

  test('changing “Match case” or “Whole words” clears the matches of the last search', async ({ app }) => {
    const { doc } = await letter('John Smith', 'john smithson');
    await openForRedaction(app, doc);
    await app.getByLabel('Match case').check();
    await search(app, 'John', '1 match on 1 page');
    await app.getByLabel('Match case').uncheck();
    await expect(app.getByTestId('search-results')).toHaveCount(0);
    await search(app, 'Smith', '2 matches on 2 pages');
    await app.getByLabel('Whole words').check();
    await expect(app.getByTestId('search-results')).toHaveCount(0);
  });
});
