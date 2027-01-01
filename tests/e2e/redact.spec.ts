import { brotliCompressSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { PDFDocument, StandardFonts, type PDFFont } from '@cantoo/pdf-lib';
import { addFiles, downloadResult, expect, expectNoErrors, holdReads, openTool, pdfFile, runPrimary, test } from './fixtures';
import { objectPdf, plainText, stream } from '../helpers/objectPdf';
import { extractText, renderPage } from '../helpers/pdfjs';

/** One page of 400 × 300 points for each text, with the text at 30, 100 from the top left. */
async function letter(...texts: string[]): Promise<{ doc: PDFDocument; font: PDFFont }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of texts) doc.addPage([400, 300]).drawText(text, { x: 30, y: 200, size: 12, font });
  return { doc, font };
}

/** A letter with a second page, whose instructions are object 7. Both pages have the same list of fonts and pictures. */
const twoPages = (objects: Record<number, string>): Uint8Array => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources 8 0 R /Contents 6 0 R >>',
  4: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources 8 0 R /Contents 7 0 R >>',
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  6: stream('BT /F1 12 Tf 30 200 Td (Letter to John Smith) Tj ET'),
  8: '<< /Font << /F1 5 0 R >> >>',
  ...objects,
});

async function openForRedaction(app: Page, doc: PDFDocument | Uint8Array): Promise<void> {
  await openTool(app, 'redact');
  await addFiles(app, [pdfFile('letter.pdf', doc instanceof Uint8Array ? doc : await doc.save())]);
  await expect(app.getByTestId('redact-overlay')).toBeVisible();
}

async function search(app: Page, word: string, result: string): Promise<void> {
  await app.getByLabel('Find text to redact').fill(word);
  await app.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(app.getByTestId('search-results')).toContainText(result);
}

/** Removes the only box on the second page again. */
async function unmarkSecondPage(app: Page): Promise<void> {
  await app.getByRole('button', { name: 'Next page' }).click();
  await expect(app.getByText('Page 2 of 2')).toBeVisible();
  await app.getByRole('button', { name: 'Select and move boxes' }).click();
  await app.getByTestId('redaction-box').click();
  await app.keyboard.press('Delete');
  await expect(app.getByTestId('redaction-box')).toHaveCount(0);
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

  test('starts when the file is open', async ({ app }) => {
    await openTool(app, 'redact');
    const release = await holdReads(app);
    await addFiles(app, [pdfFile('letter.pdf', await (await letter('Dear John Smith')).doc.save())]);
    await app.getByLabel('Find text to redact').fill('Smith');
    await expect(app.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
    await release();
    await search(app, 'Smith', '1 match on 1 page');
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

test.describe('checking the redacted file', () => {
  test('pages that cannot be read are named, before and after', async ({ app }) => {
    await openForRedaction(app, twoPages({ 7: stream('not compressed', '/Filter /BrotliDecode') }));
    await search(app, 'Smith', '1 match on 1 page');
    await expect(app.getByText('The text of page 2 could not be read and was not searched.')).toBeVisible();
    await app.getByRole('button', { name: 'Mark all' }).click();
    await redact(app);
    await expect(app.getByText('The text of page 2 could not be read', { exact: true })).toBeVisible();
    await expect(app.getByText('“Smith” may still be there, but can’t be found in the rest of the new file.')).toBeVisible();
    await expect(app.getByText('Verified')).toHaveCount(0);
  });

  test('a page that may have pictures of a redacted one has to be marked as well', async ({ app }) => {
    const compressed = brotliCompressSync(Buffer.from('BT /F1 12 Tf 30 200 Td (Copy for the files) Tj ET')).toString('latin1');
    await openForRedaction(app, twoPages({
      6: stream('q 100 0 0 50 30 200 cm /Photo Do Q'),
      7: stream(compressed, '/Filter /BrotliDecode'),
      8: '<< /Font << /F1 5 0 R >> /XObject << /Photo 9 0 R >> >>',
      9: stream('PHOTO!', '/Type /XObject /Subtype /Image /Width 6 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray'),
    }));
    await app.getByRole('button', { name: 'Redact whole page' }).click();
    await runPrimary(app);
    await app.getByRole('dialog').getByRole('button', { name: 'Redact' }).click();
    await expect(app.getByTestId('error-message')).toHaveText(/^Page 2 may contain pictures of a redacted page/);
    await app.getByRole('button', { name: 'Next page' }).click();
    await expect(app.getByText('Page 2 of 2')).toBeVisible();
    await app.getByRole('button', { name: 'Redact whole page' }).click();
    await redact(app);
    expect(await plainText((await downloadResult(app)).bytes)).not.toContain('PHOTO!');
  });

  test('a name that is still in a form field is reported with its page', async ({ app }) => {
    const { doc } = await letter('Contact: Jane Roe', 'Name:');
    const field = doc.getForm().createTextField('name');
    field.setText('Jane Roe');
    field.addToPage(doc.getPage(1), { x: 80, y: 192, width: 200, height: 24 });
    await openForRedaction(app, doc);
    await search(app, 'Jane Roe', '2 matches on 2 pages');
    await app.getByRole('button', { name: 'Mark all' }).click();
    await unmarkSecondPage(app);
    await redact(app);
    await expect(app.getByText('“Jane Roe” can still be found')).toBeVisible();
    await expect(app.getByText('It is still on page 2 (in the text or in a note, link or form field).')).toBeVisible();
    await expect(app.getByText('Verified')).toHaveCount(0);
  });

  test('a word that was found without “Match case” is also checked without it', async ({ app }) => {
    const { doc } = await letter('Letter to John Smith', 'Copy: SMITH, project ACME');
    await openForRedaction(app, doc);
    await search(app, 'smith', '2 matches on 2 pages');
    await app.getByRole('button', { name: 'Mark all' }).click();
    await unmarkSecondPage(app);
    await app.getByLabel('Match case').check(); // for the next search
    await redact(app);
    await expect(app.getByText('“smith” can still be found')).toBeVisible();
    await expect(app.getByText('Verified')).toHaveCount(0);
  });

  test('hidden information is searched as well, and removed if wanted', async ({ app }) => {
    const { doc } = await letter('Letter to John Smith', 'Appendix');
    doc.setTitle('Smith, John');
    await openForRedaction(app, doc);
    await search(app, 'Smith', '1 match on 1 page');
    await app.getByRole('button', { name: 'Mark all' }).click();
    await app.getByLabel('Remove hidden information').uncheck();
    await redact(app);
    await expect(app.getByText('It is still in the document properties. Turn on “Remove hidden information”')).toBeVisible();
    await app.getByRole('button', { name: 'Back to options' }).click();
    await app.getByLabel('Remove hidden information').check();
    await redact(app);
    await expect(app.getByText('Verified')).toBeVisible();
  });

  test('without a search, only the marked areas count as checked', async ({ app, errors }) => {
    const { doc } = await letter('Letter to John Smith');
    await openForRedaction(app, doc);
    await app.getByRole('button', { name: 'Redact whole page' }).click();
    await redact(app);
    await expect(app.getByText('Marked areas checked')).toBeVisible();
    await expect(app.getByText('Verified')).toHaveCount(0);
    expectNoErrors(errors);
  });
});
