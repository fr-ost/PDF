import type { Page } from '@playwright/test';
import { addFiles, downloadResult, expect, expectNoErrors, holdReads, openTool, pdfFile, runPrimary, settled, test, waitForPages } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';
import { protectPdf } from '../../src/pdf/engines/security';

const ALL_PERMISSIONS = { printing: 'high' as const, copying: true, modifying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true };

test.describe('interaction details', () => {
  test('the password prompt focuses the password field', async ({ app, errors }) => {
    const locked = await protectPdf({ bytes: await makeTextPdf({ pages: 1 }), name: 'l.pdf' }, { userPassword: 'open-me', permissions: ALL_PERMISSIONS });
    await openTool(app, 'unlock');
    await addFiles(app, [pdfFile('locked.pdf', locked)]);
    const dialog = app.getByRole('dialog');
    await expect(dialog.getByLabel('Password')).toBeFocused();
    // Typing straight away (no click) and pressing Enter submits the password.
    await app.keyboard.type('open-me');
    await app.keyboard.press('Enter');
    await expect(app.getByText('Password accepted')).toBeVisible();
    expectNoErrors(errors);
  });

  test('a file dropped outside a drop zone does not replace the app', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('work.pdf', await makeTextPdf({ pages: 2 }))]);
    await expect(app.getByTestId('page-card')).toHaveCount(2);
    const prevented = await app.evaluate(async () => {
      const dt = new DataTransfer();
      dt.items.add(new File(['%PDF-1.4'], 'stray.pdf', { type: 'application/pdf' }));
      const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
      const drop = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
      document.querySelector('h1')!.dispatchEvent(over);
      document.querySelector('h1')!.dispatchEvent(drop);
      return over.defaultPrevented && drop.defaultPrevented;
    });
    expect(prevented).toBe(true);
    await expect(app.getByTestId('page-card')).toHaveCount(2);
    expectNoErrors(errors);
  });

  test('Back after confirming “Leave” returns to the previous page (history stays intact)', async ({ app, errors }) => {
    await app.evaluate(() => (location.hash = '#/organize'));
    await expect(app.locator('h1')).toHaveText('Organize PDF');
    await settled(app);
    await openTool(app, 'merge');
    await addFiles(app, [pdfFile('a.pdf', await makeTextPdf({ pages: 1 })), pdfFile('b.pdf', await makeTextPdf({ pages: 1 }))]);
    await expect(app.getByTestId('file-tile')).toHaveCount(2);
    await app.goBack();
    await app.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
    await expect(app.locator('h1')).toHaveText('Organize PDF');
    await settled(app);
    await app.goBack();
    await expect(app.locator('h1')).toHaveText('Everything you need to work with PDFs.');
    expectNoErrors(errors);
  });

  test('“Leave” goes to the page that was chosen last, even after a held-back Back', async ({ app, errors }) => {
    await app.evaluate(() => (location.hash = '#/about'));
    await settled(app);
    await openTool(app, 'rotate');
    await addFiles(app, [pdfFile('work.pdf', await makeTextPdf({ pages: 2 }))]);
    await waitForPages(app, 2);
    await app.goBack();
    const question = app.getByRole('dialog').filter({ hasText: 'Leave this tool?' });
    await expect(question).toBeVisible();
    await app.keyboard.press('Control+K');
    await app.getByTestId('command-input').fill('settings');
    await app.keyboard.press('Enter');
    await question.getByRole('button', { name: 'Leave' }).click();
    await expect(app.locator('h1')).toHaveText('Settings');
    expectNoErrors(errors);
  });

  test('the question before leaving stays true when the job behind it finishes', async ({ app, errors }) => {
    await openTool(app, 'compress');
    await addFiles(app, [pdfFile('work.pdf', await makeTextPdf({ pages: 2 }))]);
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    const release = await holdReads(app);
    await runPrimary(app);
    await app.getByRole('link', { name: 'Settings' }).click();
    const question = app.getByRole('dialog').filter({ hasText: 'Leave this tool?' });
    await expect(question).toContainText('Your selected files and changes in this tool will be discarded.');
    await release();
    await expect(question).toContainText('“work-compressed.pdf” has not been downloaded yet and will be lost.');
    await question.getByRole('button', { name: 'Leave' }).click();
    await expect(app.locator('h1')).toHaveText('Settings');
    expectNoErrors(errors);
  });

  test('number fields can be cleared and retyped', async ({ app, errors }) => {
    await openTool(app, 'page-numbers');
    await addFiles(app, [pdfFile('n.pdf', await makeTextPdf({ pages: 2 }))]);
    const start = app.getByLabel('Start numbering at');
    await start.click();
    await start.press('Backspace');
    await expect(start).toHaveValue('');
    await start.pressSequentially('5');
    await expect(start).toHaveValue('5');
    expectNoErrors(errors);
  });

  test('a tool for one file says which one is open and can open another one', async ({ app, errors }) => {
    const open = app.getByTestId('open-file');
    const choose = async (file: ReturnType<typeof pdfFile>): Promise<void> => {
      const chooser = app.waitForEvent('filechooser');
      await open.getByRole('button', { name: 'Open another PDF' }).click();
      await (await chooser).setFiles([file]);
    };
    await openTool(app, 'rotate');
    await expect(open).toHaveCount(0);
    await addFiles(app, [pdfFile('wrong.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await expect(open).toContainText('wrong.pdf');
    await app.getByRole('button', { name: 'Rotate Page 1 right' }).click();
    await expect(app.getByRole('button', { name: 'Undo' })).toBeEnabled();

    await choose(pdfFile('right.pdf', await makeTextPdf({ pages: 5 })));
    await waitForPages(app, 5);
    await expect(open).toContainText('right.pdf');
    await expect(app.getByRole('button', { name: 'Undo' })).toBeDisabled();
    // One that can't be opened here leaves everything as it is.
    await choose({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('Some notes') });
    await expect(app.getByText('“notes.txt” was not added')).toBeVisible();
    await expect(open).toContainText('right.pdf');
    await waitForPages(app, 5);

    await app.getByRole('button', { name: 'Rotate Page 2 right' }).click();
    const release = await holdReads(app);
    await runPrimary(app);
    await expect(app.getByTestId('task-progress')).toBeVisible();
    await expect(open.getByRole('button')).toBeDisabled();
    await release();
    expect((await downloadResult(app)).name).toBe('right-rotated.pdf');
    expectNoErrors(errors);
  });

  test('widening the window closes the phone menu and leaves the page usable', async ({ app, errors }) => {
    await app.setViewportSize({ width: 390, height: 844 });
    await app.getByRole('button', { name: 'Open navigation' }).click();
    await expect(app.getByRole('navigation', { name: 'Main (menu)' })).toBeVisible();
    await app.setViewportSize({ width: 1360, height: 900 });
    await expect(app.getByRole('navigation', { name: 'Main (menu)' })).toBeHidden();
    // Nothing is left inert behind an invisible modal: the sidebar link works.
    await app.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link', { name: 'Settings' }).click();
    await expect(app.locator('h1')).toHaveText('Settings');
    expectNoErrors(errors);
  });

  test('page grids have two columns or more, however narrow the window is', async ({ app }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 4 }))]);
    await waitForPages(app, 4);
    const [first, second] = [app.getByTestId('page-card').nth(0), app.getByTestId('page-card').nth(1)];
    for (const width of [1360, 1024, 780, 360]) {
      await app.setViewportSize({ width, height: 800 });
      const [a, b] = [(await first.boundingBox())!, (await second.boundingBox())!];
      // In the same row, give or take the lift of a card under the mouse.
      expect(Math.abs(b.y - a.y), `at ${width} px`).toBeLessThan(5);
      // The buttons on a card leave room for the box that selects it.
      await first.hover();
      const button = (await app.getByRole('button', { name: 'Rotate page 1' }).boundingBox())!;
      expect(button.x - a.x).toBeGreaterThan(36);
    }
    await app.setViewportSize({ width: 1360, height: 900 });
  });

  test('on phones the main action follows you down long pages', async ({ app, errors }) => {
    await app.setViewportSize({ width: 390, height: 844 });
    await openTool(app, 'rotate');
    await addFiles(app, [pdfFile('long.pdf', await makeTextPdf({ pages: 12 }))]);
    await expect(app.getByTestId('page-card')).toHaveCount(12);
    const floating = app.getByTestId('floating-action');
    await expect(floating).toBeVisible();
    await expect(floating.getByRole('button')).toHaveText(/Rotate|Save|Apply/);
    // Near the real button, the floating copy gets out of the way.
    await app.getByTestId('primary-action').scrollIntoViewIfNeeded();
    await expect(floating).toBeHidden();
    expectNoErrors(errors);
  });
});

test.describe('double clicks', () => {
  /** Double-clicks the main button at the given share of its width; the second click comes once `next` is there. */
  async function doubleClickPrimary(app: Page, across: number, next: () => Promise<void>, nowUnderPointer: string): Promise<void> {
    const primary = app.getByTestId('primary-action');
    await expect(primary).toBeEnabled();
    const { width, height } = (await primary.boundingBox())!;
    await app.evaluate(() => addEventListener('click', (e) => Object.assign(window, { clicked: [e.clientX, e.clientY] }), { capture: true, once: true }));
    await primary.click({ position: { x: width * across, y: height / 2 } });
    await next();
    const under = await app.evaluate(() => document.elementFromPoint(...(window as unknown as { clicked: [number, number] }).clicked)?.closest('button, dialog')?.textContent);
    expect(under).toContain(nowUnderPointer);
    await app.mouse.down({ clickCount: 2 });
    await app.mouse.up({ clickCount: 2 });
  }

  for (const [button, across] of [['Start over', 0.9], ['Back to options', 0.5]] as const) {
    test(`on the main button do not reach “${button}” of a result that is ready at once`, async ({ app, errors }) => {
      await app.setViewportSize({ width: 1024, height: 768 });
      await openTool(app, 'compress');
      await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 5 }))]);
      await doubleClickPrimary(app, across, () => expect(app.getByTestId('result-panel')).toBeVisible(), button);
      expect(await app.getByTestId('result-panel').count()).toBe(1);
      expect(await app.locator('dialog[open]').count()).toBe(0);
      expectNoErrors(errors);
    });
  }

  test('on the main button do not cancel the job', async ({ app, errors }) => {
    await app.setViewportSize({ width: 1024, height: 768 });
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('long.pdf', await makeTextPdf({ pages: 40 }))]);
    await expect(app.getByTestId('primary-action')).toHaveText('Split into 40 files');
    await holdReads(app);
    await doubleClickPrimary(app, 0.9, () => expect(app.getByTestId('task-progress')).toBeVisible(), 'Cancel');
    expect(await app.getByTestId('task-progress').count()).toBe(1);
    expectNoErrors(errors);
  });

  test('on the main button leave the question open that the first click asked', async ({ app, errors }) => {
    await openTool(app, 'delete-pages');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByTestId('page-card').first().click();
    await doubleClickPrimary(app, 0.5, () => expect(app.getByRole('dialog')).toBeVisible(), 'Delete');
    expect(await app.locator('dialog[open]').count()).toBe(1);
    expectNoErrors(errors);
  });

  test('on Download save the file once', async ({ app, errors }) => {
    await openTool(app, 'watermark');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 2 }))]);
    await runPrimary(app);
    const saved: string[] = [];
    app.on('download', (d) => saved.push(d.suggestedFilename()));
    await app.getByTestId('download-button').dblclick();
    await expect.poll(() => saved.length).toBeGreaterThan(0);
    // A second file would arrive right after the first one; the list view is a later, separate download.
    await app.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    expect(saved).toEqual(['report-watermarked.pdf']);
    expectNoErrors(errors);
  });
});

test.describe('while a job runs', () => {
  /** A long document on a narrow window, where the main action floats above the pages. */
  async function openLongDocument(app: Page, width: number): Promise<void> {
    await app.setViewportSize({ width, height: 844 });
    await openTool(app, 'rotate');
    await addFiles(app, [pdfFile('long.pdf', await makeTextPdf({ pages: 40 }))]);
    await waitForPages(app, 40);
    await app.getByRole('button', { name: 'Rotate Page 1 right' }).click();
  }

  test('its progress and Cancel come into view on phones', async ({ app, errors }) => {
    await openLongDocument(app, 390);
    await holdReads(app);
    await app.getByTestId('floating-action').getByRole('button').click();
    await expect(app.getByTestId('task-progress')).toBeInViewport({ ratio: 1 });
    await expect(app.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });
    // Its text is above the pages of the document, so nothing may shine through.
    await expect(app.getByTestId('floating-action')).toHaveCSS('background-color', /^rgb\(/);
    expectNoErrors(errors);
  });

  test('an error comes into view on narrow windows', async ({ app }) => {
    await openLongDocument(app, 960);
    await app.evaluate(() => void (Blob.prototype.arrayBuffer = () => Promise.reject(new Error('The file could not be read.'))));
    await app.getByTestId('floating-action').getByRole('button').click();
    await expect(app.getByTestId('error-message')).toBeInViewport({ ratio: 1 });
    await expect(app.getByRole('button', { name: 'Retry' })).toBeInViewport({ ratio: 1 });
  });

  test('an error has room for its text next to or above its buttons', async ({ app }) => {
    await openTool(app, 'compress');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 1 }))]);
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    await app.evaluate(() => void (Blob.prototype.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotReadableError'))));
    await runPrimary(app);
    for (const width of [1360, 390]) {
      await app.setViewportSize({ width, height: 844 });
      await expect.poll(async () => (await app.getByTestId('error-message').boundingBox())?.width ?? 0).toBeGreaterThan(190);
    }
  });

  test('no files can be added, and removing the last one ends the job', async ({ app, errors }) => {
    const files = [pdfFile('one.pdf', await makeTextPdf({ pages: 1 })), pdfFile('two.pdf', await makeTextPdf({ pages: 1 }))];
    await openTool(app, 'merge');
    await addFiles(app, files);
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    const release = await holdReads(app);
    await runPrimary(app);
    await expect(app.getByTestId('task-progress')).toBeVisible();
    await expect(app.getByRole('button', { name: 'Add more' })).toBeDisabled();
    for (const name of ['one.pdf', 'two.pdf']) await app.getByRole('button', { name: `Remove ${name}` }).click();
    await release();
    // The next files start from the options again, not in the middle of the old job.
    await addFiles(app, files);
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    await expect(app.getByTestId('task-progress')).toHaveCount(0);
    expectNoErrors(errors);
  });
});
