import type { Page } from '@playwright/test';
import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, settled, test } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';

/** Splits a three-page PDF, so the result has three files. */
async function splitThreePages(app: Page): Promise<void> {
  await openTool(app, 'split');
  await addFiles(app, [pdfFile('three.pdf', await makeTextPdf({ pages: 3 }))]);
  await runPrimary(app);
  await expect(app.getByTestId('result-panel')).toBeVisible();
}

test.describe('a finished result', () => {
  test('is not given up without a question until it was downloaded', async ({ app, errors }) => {
    await openTool(app, 'compress');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 1 }))]);
    await runPrimary(app);
    await expect(app.getByTestId('result-panel')).toBeVisible();
    for (const [leave, title] of [[app.getByRole('link', { name: 'Settings' }), 'Leave this tool?'], [app.getByTestId('start-over'), 'Start over?']] as const) {
      await leave.click();
      const question = app.getByRole('dialog').filter({ hasText: title });
      await expect(question).toContainText('“report-compressed.pdf” has not been downloaded yet and will be lost.');
      await question.getByRole('button', { name: 'Cancel' }).click();
      await expect(app.getByTestId('result-panel')).toBeVisible();
    }
    await downloadResult(app);
    await app.getByRole('link', { name: 'Settings' }).click();
    await expect(app.locator('h1')).toHaveText('Settings');
    expectNoErrors(errors);
  });

  test('of several files asks until each one was saved, one by one or as a ZIP', async ({ app, errors }) => {
    await splitThreePages(app);
    const question = app.getByRole('dialog').filter({ hasText: 'Start over?' });
    await app.getByTestId('start-over').click();
    await expect(question).toContainText('The 3 new files have not been downloaded yet and will be lost.');
    await app.keyboard.press('Escape');
    for (const [name, message] of [
      ['three-page-2.pdf', '2 of the 3 new files have not been downloaded yet and will be lost.'],
      ['three-page-1.pdf', '1 of the 3 new files has not been downloaded yet and will be lost.'],
    ] as const) {
      const [download] = await Promise.all([app.waitForEvent('download'), app.getByRole('button', { name: `Download ${name}` }).click()]);
      expect(download.suggestedFilename()).toBe(name);
      await app.getByTestId('start-over').click();
      await expect(question).toContainText(message);
      await app.keyboard.press('Escape');
    }
    await app.getByTestId('start-over').click();
    await question.getByRole('button', { name: 'Start over' }).click();
    await expect(app.getByTestId('dropzone')).toBeVisible();

    await splitThreePages(app);
    await downloadResult(app, 'download-all-button');
    await app.getByTestId('start-over').click();
    await expect(app.getByTestId('dropzone')).toBeVisible();
    expectNoErrors(errors);
  });
});

test.describe('with “Ask where to save”', () => {
  test.beforeEach(async ({ app }) => {
    await app.evaluate(() => (location.hash = '#/settings'));
    await settled(app);
    const ask = app.getByRole('switch', { name: /Ask where to save/ });
    await ask.click();
    await expect(ask).toHaveAttribute('aria-checked', 'true');
  });
  test.afterEach(async ({ app }) => {
    await app.evaluate(() => chrome.storage.local.remove('settings'));
  });

  test('cancelling the dialog saves nothing and says nothing', async ({ app, errors }) => {
    await splitThreePages(app);
    await app.evaluate(() => {
      const asked: string[] = [];
      Object.assign(window, {
        asked,
        showSaveFilePicker: (o: { suggestedName: string }) => {
          asked.push(o.suggestedName);
          return Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));
        },
      });
    });
    for (const button of [app.getByTestId('download-all-button'), app.getByRole('button', { name: 'Download three-page-1.pdf' })]) await button.click();
    await expect.poll(() => app.evaluate(() => (window as unknown as { asked: string[] }).asked.toSorted())).toEqual(['three-page-1.pdf', 'three-split.zip']);
    await app.getByTestId('start-over').click();
    await expect(app.getByRole('dialog')).toContainText('The 3 new files have not been downloaded yet');
    expect(await app.getByText(/^Saved /).count()).toBe(0);
    expectNoErrors(errors);
  });

  test('a file that cannot be written there is not reported as saved', async ({ app, errors }) => {
    await splitThreePages(app);
    const downloads: string[] = [];
    app.on('download', (d) => downloads.push(d.suggestedFilename()));
    await app.evaluate(() => {
      const createWritable = async () => ({ write: () => Promise.reject(new DOMException('The disk is full.', 'QuotaExceededError')), close: async () => undefined });
      Object.assign(window, { showSaveFilePicker: async () => ({ createWritable }) });
    });
    await app.getByRole('button', { name: 'Download three-page-1.pdf' }).click();
    await expect(app.getByRole('alert')).toContainText('“three-page-1.pdf” could not be saved there. Try another folder.');
    await app.getByTestId('start-over').click();
    await expect(app.getByRole('dialog')).toContainText('The 3 new files have not been downloaded yet');
    expect(await app.getByText(/^Saved /).count()).toBe(0);
    expect(downloads).toEqual([]);
    expectNoErrors(errors);
  });
});
