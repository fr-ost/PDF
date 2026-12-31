import { unzipSync } from 'fflate';
import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test, waitForPages } from './fixtures';
import { fileWith, marksIn } from '../helpers/bookmarks';
import { makeTextPdf } from '../helpers/fixtures';
import { extractText, pageInfo } from '../helpers/pdfjs';
import { protectPdf } from '../../src/pdf/engines/security';

const pageNumbers = (texts: string[]) => texts.map((t) => /Page (\d+)/.exec(t)?.[1]);

test.describe('organize tools', () => {
  test('merge combines files in the chosen order', async ({ app, errors }) => {
    await openTool(app, 'merge');
    await addFiles(app, [pdfFile('first.pdf', await makeTextPdf({ pages: 2, label: 'First' })), pdfFile('second.pdf', await makeTextPdf({ pages: 1, label: 'Second' }))]);
    await expect(app.getByTestId('file-tile')).toHaveCount(2);
    // Move "second.pdf" before "first.pdf" with the keyboard-accessible button.
    await app.getByRole('button', { name: 'Move second.pdf earlier' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(out.name).toBe('second-merged.pdf');
    const text = await extractText(out.bytes);
    expect(text).toHaveLength(3);
    expect(text[0]).toContain('Second 1');
    expect(text[2]).toContain('First 2');
    expectNoErrors(errors);
  });

  test('merged files keep their bookmarks, below one for each file if wanted', async ({ app, errors }) => {
    const files = [pdfFile('Report 2025.pdf', await fileWith(2, [['Intro', 0], ['Results', 1]])), pdfFile('Zusatz für Žofie.PDF', await fileWith(1, []))];
    const perFile = app.getByRole('checkbox', { name: 'Add a bookmark for each file' });
    await openTool(app, 'merge');
    await addFiles(app, files);
    await expect(perFile).not.toBeChecked();
    await runPrimary(app);
    expect(await marksIn((await downloadResult(app)).bytes)).toEqual([['Intro', 0], ['Results', 1]]);
    await app.getByRole('button', { name: 'Back to options' }).click();
    await perFile.check();
    await runPrimary(app);
    expect(await marksIn((await downloadResult(app)).bytes)).toEqual([['Report 2025', 0, [['Intro', 0], ['Results', 1]]], ['Zusatz für Žofie', 2]]);
    expectNoErrors(errors);
  });

  test('split every page produces a ZIP of single-page PDFs', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 4 }))]);
    await waitForPages(app, 4);
    await runPrimary(app);
    const zip = await downloadResult(app, 'download-all-button');
    expect(zip.name).toBe('report-split.zip');
    const files = unzipSync(zip.bytes);
    expect(Object.keys(files).sort()).toEqual(['report-page-1.pdf', 'report-page-2.pdf', 'report-page-3.pdf', 'report-page-4.pdf']);
    expect((await extractText(files['report-page-3.pdf']!))[0]).toContain('Page 3');
    expectNoErrors(errors);
  });

  test('split by custom ranges validates input', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 5 }))]);
    await waitForPages(app, 5);
    await app.getByText('Custom ranges').click();
    const input = app.getByLabel('Ranges', { exact: true });
    await input.fill('1-9');
    await input.blur();
    await expect(app.getByText('Page 9 doesn’t exist — this document has 5 pages.').first()).toBeVisible();
    await input.fill('1-2, 3-5');
    await runPrimary(app);
    await expect(app.getByTestId('result-panel')).toBeVisible();
    await expect(app.getByRole('list', { name: 'Output files' }).getByRole('listitem')).toHaveCount(2);
    expectNoErrors(errors);
  });

  test('split keeps the order of the typed pages and gives every file its own name', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 5 }))]);
    await waitForPages(app, 5);
    await app.getByText('Custom ranges').click();
    await app.getByLabel('Ranges', { exact: true }).fill('5-3, 1, 1');
    await expect(app.getByRole('list', { name: 'Files to be created' }).getByRole('listitem')).toHaveText([/pages 5-3$/, /page 1$/, /page 1$/]);
    await runPrimary(app);
    const files = unzipSync((await downloadResult(app, 'download-all-button')).bytes);
    expect(Object.keys(files)).toEqual(['doc-pages-5-3.pdf', 'doc-page-1.pdf', 'doc-page-1 (2).pdf']);
    await expect(app.getByRole('list', { name: 'Output files' }).getByRole('listitem')).toContainText(Object.keys(files));
    expect(pageNumbers(await extractText(files['doc-pages-5-3.pdf']!))).toEqual(['5', '4', '3']);
    expectNoErrors(errors);
  });

  test('split counts the files that its preview leaves out', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('long.pdf', await makeTextPdf({ pages: 230 }))]);
    await expect(app.getByTestId('primary-action')).toHaveText('Split into 230 files');
    await expect(app.getByRole('list', { name: 'Files to be created' }).getByRole('listitem').last()).toHaveText('and 30 more files');
    expectNoErrors(errors);
  });

  test('split says why there is nothing to split', async ({ app, errors }) => {
    await openTool(app, 'split');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByText('Custom ranges').click();
    await app.getByLabel('Ranges', { exact: true }).fill('1-last');
    await expect(app.getByTestId('primary-action')).toBeDisabled();
    await expect(app.getByText('That is still the whole document in one file.')).toBeVisible();
    // The same pages backwards are another document.
    await app.getByLabel('Ranges', { exact: true }).fill('3-1');
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    expectNoErrors(errors);
  });

  for (const [tool, text] of [['split', 'This PDF has only one page.'], ['extract', 'last (1 page)']] as const) {
    test(`${tool} describes a PDF with one page as such`, async ({ app, errors }) => {
      await openTool(app, tool);
      await addFiles(app, [pdfFile('one.pdf', await makeTextPdf({ pages: 1 }))]);
      await expect(app.getByText(text)).toBeVisible();
      expectNoErrors(errors);
    });
  }

  test('extract selected pages into one PDF', async ({ app, errors }) => {
    await openTool(app, 'extract');
    await addFiles(app, [pdfFile('book.pdf', await makeTextPdf({ pages: 6 }))]);
    await waitForPages(app, 6);
    await app.getByLabel('Pages to extract').fill('2, 5-6');
    await expect(app.locator('[data-testid=page-card][data-selected]')).toHaveCount(3);
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['2', '5', '6']);
    expectNoErrors(errors);
  });

  test('rotate selected pages', async ({ app, errors }) => {
    await openTool(app, 'rotate');
    await addFiles(app, [pdfFile('scan.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByTestId('page-card').nth(1).click();
    await app.getByRole('button', { name: 'Right 90°' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    expect((await pageInfo(out.bytes)).map((p) => p.rotation)).toEqual([0, 90, 0]);
    expectNoErrors(errors);
  });

  test('reorder pages (reverse)', async ({ app, errors }) => {
    await openTool(app, 'reorder');
    await addFiles(app, [pdfFile('order.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByRole('button', { name: 'Reverse order' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['3', '2', '1']);
    expectNoErrors(errors);
  });

  test('reorder pages by keyboard drag-and-drop', async ({ app, errors }) => {
    await openTool(app, 'reorder');
    await addFiles(app, [pdfFile('kbd.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    const first = app.getByTestId('page-card').first();
    await first.focus();
    await app.keyboard.press('Space');
    await expect(app.getByText(/1 · page 1 is over position 1 of 3/)).toBeAttached();
    await app.waitForTimeout(250); // dnd-kit starts listening for arrow keys on the next tick
    await app.keyboard.press('ArrowRight');
    await expect(app.getByText(/is over position 2 of 3/)).toBeAttached();
    await app.keyboard.press('Space');
    await expect(app.getByTestId('page-card').first()).toHaveAttribute('aria-label', /page 2/);
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['2', '1', '3']);
    expectNoErrors(errors);
  });

  test('reorder pages by dragging with the mouse', async ({ app, errors }) => {
    await openTool(app, 'reorder');
    await addFiles(app, [pdfFile('drag.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    const cards = app.getByTestId('page-card');
    const from = (await cards.nth(0).boundingBox())!;
    const to = (await cards.nth(2).boundingBox())!;
    await app.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await app.mouse.down();
    await app.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await app.mouse.move(to.x + to.width / 2 + 4, to.y + to.height / 2, { steps: 2 });
    await app.mouse.up();
    await expect(cards.last()).toHaveAttribute('aria-label', /page 1/);
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['2', '3', '1']);
    expectNoErrors(errors);
  });

  test('delete pages asks for confirmation', async ({ app, errors }) => {
    await openTool(app, 'delete-pages');
    await addFiles(app, [pdfFile('trim.pdf', await makeTextPdf({ pages: 4 }))]);
    await waitForPages(app, 4);
    await app.getByTestId('page-card').nth(0).click();
    await app.getByTestId('page-card').nth(2).click();
    await runPrimary(app);
    await expect(app.getByRole('dialog').getByText('Delete 2 pages?')).toBeVisible();
    await app.getByRole('dialog').getByRole('button', { name: 'Delete pages' }).click();
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['2', '4']);
    expectNoErrors(errors);
  });

  test('the question before deleting names a single page', async ({ app, errors }) => {
    await openTool(app, 'delete-pages');
    await addFiles(app, [pdfFile('trim.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByTestId('page-card').nth(2).click();
    await runPrimary(app);
    await expect(app.getByRole('dialog')).toContainText('Page 3 will be removed from the new PDF. 2 pages will remain.');
    expectNoErrors(errors);
  });

  test('organize combines and edits pages from two files', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('a.pdf', await makeTextPdf({ pages: 2, label: 'A' })), pdfFile('b.pdf', await makeTextPdf({ pages: 2, label: 'B' }))]);
    await waitForPages(app, 4);
    await app.getByTestId('page-card').nth(1).hover();
    await app.getByRole('button', { name: 'Delete page 2' }).click();
    await waitForPages(app, 3);
    await app.getByTestId('page-card').nth(2).hover();
    await app.getByRole('button', { name: 'Rotate page 3' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    const text = await extractText(out.bytes);
    expect(text.map((t) => /([AB]) (\d)/.exec(t)?.[0])).toEqual(['A 1', 'B 1', 'B 2']);
    expect((await pageInfo(out.bytes)).map((p) => p.rotation)).toEqual([0, 0, 90]);
    expectNoErrors(errors);
  });

  test('organize copies pages and adds blank ones', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    const cards = app.getByTestId('page-card');
    await cards.nth(1).click();
    await app.getByRole('button', { name: 'Duplicate', exact: true }).click();
    await waitForPages(app, 4);
    await expect(cards.nth(2)).toHaveAccessibleName('3 · page 2');
    // The copy is selected, and what is added next comes after it.
    await expect(cards.nth(2)).toBeChecked();
    await expect(cards.nth(1)).not.toBeChecked();
    await app.getByRole('button', { name: 'Blank page' }).click();
    await waitForPages(app, 5);
    await expect(cards.nth(3)).toHaveAccessibleName('4 · blank page');
    await expect(cards.nth(3).getByRole('img', { name: 'Blank page' })).toBeVisible();
    // One card can be copied without selecting it.
    await cards.nth(4).hover();
    await app.getByRole('button', { name: 'Duplicate page 5' }).click();
    await waitForPages(app, 6);
    await expect(cards.nth(3)).toBeChecked();
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(pageNumbers(await extractText(out.bytes))).toEqual(['1', '2', '2', undefined, '3', '3']);
    const [first, , , blank] = await pageInfo(out.bytes);
    expect(blank).toEqual(first);
    expectNoErrors(errors);
  });

  test('organize takes changes back, with buttons and keys', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 4 }))]);
    await waitForPages(app, 4);
    const cards = app.getByTestId('page-card');
    const [undo, redo] = [app.getByRole('button', { name: 'Undo' }), app.getByRole('button', { name: 'Redo' })];
    await expect(undo).toBeDisabled();
    await cards.nth(0).click();
    await cards.nth(2).click();
    // Nothing is asked, because it can be taken back.
    await app.keyboard.press('Delete');
    await waitForPages(app, 2);
    await app.keyboard.press('Control+z');
    await waitForPages(app, 4);
    await expect(cards.nth(2)).toBeChecked();
    await expect(redo).toBeEnabled();
    await app.getByRole('button', { name: 'Right' }).click();
    await expect(redo).toBeDisabled();
    await expect(app.getByText('90°')).toHaveCount(2);
    await app.getByRole('button', { name: 'Reset' }).click();
    await expect(app.getByText('90°')).toHaveCount(0);
    await undo.click();
    await expect(app.getByText('90°')).toHaveCount(2);
    await undo.click();
    await expect(app.getByText('90°')).toHaveCount(0);
    await app.keyboard.press('Control+y');
    await expect(app.getByText('90°')).toHaveCount(2);
    // In the name of the file, the keys are those of the field.
    const name = app.getByLabel('Output file name');
    await name.pressSequentially('ab');
    await name.press('Control+z');
    await expect(app.getByText('90°')).toHaveCount(2);
    await name.press('Delete');
    await waitForPages(app, 4);
    expectNoErrors(errors);
  });

  test('organize shows pages that are added out of sight', async ({ app }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('long.pdf', await makeTextPdf({ pages: 150 }))]);
    await waitForPages(app, 150);
    await app.getByRole('button', { name: 'Blank page' }).click();
    await waitForPages(app, 151);
    await expect(app.getByRole('checkbox', { name: '151 · blank page' })).toBeInViewport({ ratio: 0.9 });
    await expect(app.getByText('1 of 151 pages selected')).toBeAttached();
  });

  test('Ctrl+A selects the pages, not the text on the screen', async ({ app }) => {
    await openTool(app, 'extract');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.keyboard.press('Control+a');
    await expect(app.getByRole('checkbox', { name: /^Page \d$/, checked: true })).toHaveCount(3);
    expect(await app.evaluate(() => String(getSelection()))).toBe('');
    // In a field it is about the text there.
    const field = app.getByLabel('Pages to extract');
    await field.fill('2');
    await field.press('Control+a');
    await field.press('Backspace');
    await expect(app.getByRole('checkbox', { checked: true })).toHaveCount(0);
  });

  test('changes of the page order can be taken back', async ({ app }) => {
    await openTool(app, 'reorder');
    await addFiles(app, [pdfFile('report.pdf', await makeTextPdf({ pages: 3 }))]);
    await waitForPages(app, 3);
    await app.getByRole('button', { name: 'Reverse order' }).click();
    await expect(app.getByTestId('page-card').first()).toHaveAccessibleName('1 · page 3');
    await app.getByRole('button', { name: 'Undo' }).click();
    await expect(app.getByTestId('page-card').first()).toHaveAccessibleName('1 · page 1');
    await expect(app.getByTestId('primary-action')).toBeDisabled();
  });

  test('organize says which file a page comes from', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('contract.pdf', await makeTextPdf({ pages: 2 }))]);
    await waitForPages(app, 2);
    const cards = app.getByTestId('page-card');
    await expect(cards.nth(1)).toHaveAccessibleName('2 · page 2');
    await addFiles(app, [pdfFile('invoice.pdf', await makeTextPdf({ pages: 1 }))]);
    await waitForPages(app, 3);
    await expect(cards.nth(1)).toHaveAccessibleName('2 · page 2 of contract.pdf');
    await expect(cards.nth(2)).toHaveAccessibleName('3 · page 1 of invoice.pdf');
    await app.getByRole('button', { name: 'Delete page 1' }).click();
    await expect(cards.nth(0)).toHaveAccessibleName('1 · page 2 of contract.pdf');
    expectNoErrors(errors);
  });

  test('organize keeps deleted pages deleted when another file is added', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('a.pdf', await makeTextPdf({ pages: 2, label: 'Alpha' })), pdfFile('b.pdf', await makeTextPdf({ pages: 2, label: 'Beta' }))]);
    await waitForPages(app, 4);
    for (const left of [3, 2]) {
      await app.getByTestId('page-card').nth(2).hover();
      await app.getByRole('button', { name: 'Delete page 3' }).click();
      await waitForPages(app, left);
    }
    await addFiles(app, [pdfFile('c.pdf', await makeTextPdf({ pages: 1, label: 'Gamma' }))]);
    await expect(app.getByText('3 pages from 3 files')).toBeVisible();
    await runPrimary(app);
    const text = await extractText((await downloadResult(app)).bytes);
    expect(text.map((t) => /Alpha|Beta|Gamma/.exec(t)?.[0])).toEqual(['Alpha', 'Alpha', 'Gamma']);
    expectNoErrors(errors);
  });

  test('organize follows the order of new files after starting over', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('first.pdf', await makeTextPdf({ pages: 2 }))]);
    await waitForPages(app, 2);
    await app.getByTestId('page-card').nth(1).hover();
    await app.getByRole('button', { name: 'Delete page 2' }).click();
    await waitForPages(app, 1);
    await runPrimary(app);
    await downloadResult(app);
    await app.getByTestId('start-over').click();
    // The first file needs a password, so the second one is ready before it.
    const locked = await protectPdf(
      { bytes: await makeTextPdf({ pages: 1, label: 'Locked' }), name: 'locked.pdf' },
      { userPassword: 'open-me', permissions: { printing: 'high', copying: true, modifying: true, annotating: true, fillingForms: true, contentAccessibility: true, documentAssembly: true } },
    );
    await addFiles(app, [pdfFile('1-locked.pdf', locked), pdfFile('2-plain.pdf', await makeTextPdf({ pages: 1, label: 'Plain' }))]);
    await waitForPages(app, 1);
    await app.getByRole('dialog').getByLabel('Password').fill('open-me');
    await app.keyboard.press('Enter');
    await waitForPages(app, 2);
    await runPrimary(app);
    const text = await extractText((await downloadResult(app)).bytes);
    expect(text.map((t) => /Locked|Plain/.exec(t)?.[0])).toEqual(['Locked', 'Plain']);
    expectNoErrors(errors);
  });

  test('a typed output name also names extracted pages, and is forgotten when starting over', async ({ app, errors }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 2 }))]);
    await waitForPages(app, 2);
    await app.getByTestId('page-card').first().click();
    const extract = app.getByRole('button', { name: 'Extract selected as new PDF' });
    await extract.click();
    expect((await downloadResult(app)).name).toBe('doc-organized-selection.pdf');
    await app.getByRole('button', { name: 'Back to options' }).click();
    await app.getByLabel('Output file name').fill('Contract');
    await extract.click();
    expect((await downloadResult(app)).name).toBe('Contract.pdf');
    await app.getByTestId('start-over').click();
    await addFiles(app, [pdfFile('other.pdf', await makeTextPdf({ pages: 1 }))]);
    await waitForPages(app, 1);
    await expect(app.getByLabel('Output file name')).toHaveValue('');
    expectNoErrors(errors);
  });

  test('Retry repeats “Extract selected” with the selected pages only', async ({ app }) => {
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 4 }))]);
    await waitForPages(app, 4);
    await app.getByTestId('page-card').nth(1).click();
    // The first read runs out of memory; the next one works.
    await app.evaluate(() => {
      const real = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = () => {
        Blob.prototype.arrayBuffer = real;
        return Promise.reject(new RangeError('Array buffer allocation failed'));
      };
    });
    await app.getByRole('button', { name: 'Extract selected as new PDF' }).click();
    await app.getByRole('button', { name: 'Retry' }).click();
    const text = await extractText((await downloadResult(app)).bytes);
    expect(pageNumbers(text)).toEqual(['2']);
  });
});
