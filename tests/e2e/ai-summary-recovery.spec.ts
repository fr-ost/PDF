/**
 * Regression tests for AI Summary and the shared text extraction.
 */
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import type { Page } from '@playwright/test';
import { addFiles, expect, openTool, pdfFile, test } from './fixtures';
import { installFakeLanguageModel, installFakeSummarizer } from './fakeAi';
import { makeProsePdf } from '../helpers/fixtures';

/** An invoice: 40 short lines, no sentence punctuation (like most invoices, forms, slides and price lists). */
async function invoicePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595.28, 841.89]);
  page.drawText('INVOICE 2026-114   Northwind Traders   Due 30 June 2026', { x: 50, y: 790, size: 14, font });
  for (let i = 0; i < 40; i++) page.drawText(`Item ${i + 1}   Warehouse shelf unit type ${i + 1}   qty ${i + 2}   ${(i + 3) * 17} EUR`, { x: 50, y: 760 - i * 17, size: 11, font });
  return doc.save();
}

/** Three readable pages; the content stream of page 2 is damaged. */
function onePageDamagedPdf(): Uint8Array {
  const text = (n: number) => `BT /F1 12 Tf 40 700 Td (Page ${n} explains the yearly results of the Northwind company in plain English words and sentences.) Tj ET`;
  const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  const page = (n: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents ${n + 10} 0 R >>`;
  const objects: Record<number, string> = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
    3: page(1), 4: page(2), 5: page(3),
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    11: stream(text(1)), 12: '<< /Length 10 ) >>\nstream\n0123456789\nendstream', 13: stream(text(3)),
  };
  let out = '%PDF-1.7\n';
  const offsets: Record<number, number> = {};
  for (const [n, body] of Object.entries(objects)) {
    offsets[Number(n)] = out.length;
    out += `${n} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += 'xref\n0 14\n';
  for (let i = 0; i < 14; i++) out += offsets[i] === undefined ? '0000000000 65535 f \n' : `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  return new Uint8Array(Buffer.from(`${out}trailer\n<< /Size 14 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1'));
}

async function openSummary(app: Page, availability: Parameters<typeof installFakeSummarizer>[1]) {
  await installFakeSummarizer(app, availability);
  await app.reload();
  await openTool(app, 'ai-summary');
}

test.describe('AI Summary', () => {
  test('Quick summary shows something for a document without full sentences', async ({ app }) => {
    await openSummary(app, 'none');
    await addFiles(app, [pdfFile('invoice.pdf', await invoicePdf())]);
    const button = app.getByTestId('primary-action');
    await expect(button).toHaveText('Quick summary');
    await expect(button).toBeEnabled();
    await button.click();
    await expect(app.getByTestId('summary-output')).toContainText(/Warehouse shelf unit/, { timeout: 5000 });
  });

  test('does not say the device is unsupported while the check is still running', async ({ app }) => {
    await app.addInitScript(() => {
      Object.defineProperty(window, 'Summarizer', {
        configurable: true,
        value: { availability: () => new Promise((resolve) => setTimeout(() => resolve('available'), 6000)), create: () => Promise.reject(new Error('not used')) },
      });
    });
    await app.reload();
    await openTool(app, 'ai-summary');
    await addFiles(app, [pdfFile('report.pdf', await makeProsePdf())]);
    await expect(app.getByText(/· \d+ words/)).toBeVisible();
    await expect(app.getByText('Unique AI isn’t available on this device.')).toHaveCount(0, { timeout: 2000 });
    await expect(app.getByTestId('primary-action')).toBeDisabled({ timeout: 2000 });
  });

  test('explains a damaged PDF and offers another file', async ({ app }) => {
    await openSummary(app, 'available');
    await addFiles(app, [pdfFile('broken.pdf', new TextEncoder().encode('%PDF-1.7\nthis is not really a PDF document\n%%EOF'))]);
    await expect(app.locator('[data-tool="ai-summary"] [data-testid=dropzone]')).toHaveCount(0);
    await expect(app.locator('[data-tool="ai-summary"]').getByText(/damaged|can’t be opened|could not be read/i).first()).toBeVisible({ timeout: 5000 });
    await expect(app.getByRole('button', { name: /another file/i })).toBeVisible();
  });

  test('one damaged page does not hide the text of the other pages (summary)', async ({ app }) => {
    await openSummary(app, 'none');
    await addFiles(app, [pdfFile('report.pdf', onePageDamagedPdf())]);
    await expect(app.getByText('3 pages')).toBeVisible();
    await expect(app.getByText('The text of this PDF could not be read.')).toHaveCount(0, { timeout: 3000 });
    await expect(app.getByTestId('primary-action')).toBeEnabled({ timeout: 3000 });
  });

  test('one damaged page does not hide the text of the other pages (chat)', async ({ app }) => {
    await installFakeLanguageModel(app, 'none');
    await app.reload();
    await openTool(app, 'ai-chat');
    await addFiles(app, [pdfFile('report.pdf', onePageDamagedPdf())]);
    await expect(app.getByTestId('chat-input')).toBeEnabled({ timeout: 5000 });
  });

  test('cancelling Regenerate brings the previous summary back', async ({ app }) => {
    await openSummary(app, 'available');
    await addFiles(app, [pdfFile('report.pdf', await makeProsePdf())]);
    await expect(app.getByTestId('primary-action')).toHaveText('Summarize with AI');
    await app.getByTestId('primary-action').click();
    await expect(app.getByRole('button', { name: 'Regenerate' })).toBeVisible();
    await expect(app.getByTestId('summary-output')).toContainText('Key risks');
    await app.getByRole('button', { name: 'Regenerate' }).click();
    await app.getByRole('button', { name: /cancel/i }).click();
    await expect(app.getByTestId('summary-output')).toContainText('Key risks', { timeout: 3000 });
  });

  test('a summary that stops with an error keeps the text written so far and names the real cause', async ({ app }) => {
    // Name and message as in Chromium's exception_helpers.cc when an answer reaches the output limit.
    await app.addInitScript(() => {
      const instance = {
        inputQuota: 6000,
        measureInputUsage: async (t: string) => Math.ceil(t.length / 4),
        summarize: async () => '',
        summarizeStreaming: () =>
          new ReadableStream<string>({
            async start(controller) {
              controller.enqueue('* Revenue grew 18% year over year.\n* Operating costs fell');
              await new Promise((r) => setTimeout(r, 400));
              controller.error(new DOMException('The response exceeded output limits and was truncated.', 'QuotaExceededError'));
            },
          }),
        destroy() {},
      };
      Object.defineProperty(window, 'Summarizer', { configurable: true, value: { availability: async () => 'available', create: async () => instance } });
    });
    await app.reload();
    await openTool(app, 'ai-summary');
    await addFiles(app, [pdfFile('report.pdf', await makeProsePdf())]);
    await expect(app.getByTestId('primary-action')).toHaveText('Summarize with AI');
    await app.getByTestId('primary-action').click();
    await expect(app.getByTestId('summary-output')).toContainText('Revenue grew 18%');
    await expect(app.getByRole('alert')).toBeVisible();
    await expect.soft(app.getByRole('alert')).not.toContainText(/section of this document is too long/i, { timeout: 1500 });
    await expect(app.getByTestId('summary-output')).toContainText('Revenue grew 18%', { timeout: 1500 });
  });

  test('a language Unique AI lacks is not reported as an unsupported device', async ({ app }) => {
    await app.addInitScript(() => {
      Object.defineProperty(window, 'Summarizer', {
        configurable: true,
        value: { availability: async (o: { outputLanguage?: string }) => (o.outputLanguage === 'es' ? 'unavailable' : 'available'), create: () => Promise.reject(new Error('not used')) },
      });
    });
    await app.reload();
    await openTool(app, 'ai-summary');
    await addFiles(app, [pdfFile('report.pdf', await makeProsePdf())]);
    await expect(app.getByTestId('ai-status')).toContainText('Unique AI is ready');
    await app.getByLabel('Language').selectOption('es');
    await expect(app.getByTestId('primary-action')).toBeVisible();
    await app.waitForTimeout(500);
    await expect(app.getByText('This device doesn’t meet the requirements yet.')).toHaveCount(0, { timeout: 1500 });
  });

  test('says so when the chosen pages have no text', async ({ app }) => {
    await openSummary(app, 'available');
    const doc = await PDFDocument.load(await makeProsePdf());
    const total = doc.getPageCount() + 1;
    doc.addPage([595.28, 841.89]); // like a scanned page: nothing selectable
    await addFiles(app, [pdfFile('report.pdf', await doc.save())]);
    await expect(app.getByText(/· \d+ words/)).toBeVisible();
    await app.getByText('Range', { exact: true }).click();
    await app.locator('#page-range').fill(String(total));
    await expect(app.getByText('summarizing 1 page')).toBeVisible();
    await expect(app.getByTestId('primary-action')).toBeDisabled();
    await expect(app.locator('[data-tool="ai-summary"]').getByText(/no (selectable )?text/i)).toBeVisible({ timeout: 1500 });
  });
});
