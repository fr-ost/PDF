/** The PDF editor: changing what is in a document, adding to it, and saving both. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeTextPdf } from '../helpers/fixtures';
import { renderPage, textByFont } from '../helpers/pdfjs';
import { REPORT, click, differences, drag, locate, onPage, openInEditor, overlayOf, print, readPages, remember, withPicture } from './editorHelpers';
import type { Page } from '@playwright/test';
import { downloadResult, expect, expectNoErrors, openTool, runPrimary, test } from './fixtures';

test.describe('changing the text of a document', () => {
  test('a word is replaced in the file itself, and nothing else on the page moves', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await app.waitForTimeout(500);
    await remember(app, 'before');
    const word = await locate(bytes, 'twelve');
    await click(app, word, { count: 2 });
    await expect(app.getByTestId('caret')).toBeAttached();
    // The page without this text is made as soon as the text is chosen. Nobody types faster than that.
    await app.waitForTimeout(400);
    await app.keyboard.type('thirty');
    await expect(app.getByTestId('text-editor')).toHaveValue('Sales in the northern region grew by thirty percent.');
    await remember(app, 'typed');
    await app.waitForTimeout(1200);
    await remember(app, 'exact');
    const line = { from: word.y - 14, to: word.y + 10 };
    expect(await differences(app, 'before', 'typed')).toBeGreaterThan(20);
    expect(await differences(app, 'before', 'typed', line)).toBe(0);
    expect(await differences(app, 'before', 'exact', line)).toBe(0);
    // What is shown while someone types looks like the page of the finished file.
    expect(await differences(app, 'typed', 'exact')).toBeLessThan(12);

    await runPrimary(app);
    const out = await downloadResult(app);
    expect(out.name).toBe('report-edited.pdf');
    const [first, second] = await readPages(out.bytes);
    expect(first).toContain('Sales in the northern region grew by thirty percent.');
    expect(first).not.toContain('twelve');
    expect(first).toContain('The new warehouse in Rotterdam opened in March');
    expect(second).toBe((await readPages(bytes))[1]);
    expectNoErrors(errors);
  });

  test('a paragraph flows into new lines while it is written', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await click(app, await locate(bytes, 'Rotterdam'));
    const height = async (): Promise<number> => (await app.locator('.page-frame').first().boundingBox())!.height;
    const before = await height();
    await app.keyboard.press('Control+End');
    await app.keyboard.type(' Its night shift starts in autumn, when the second hall is finished and all of the new staff have been trained.');
    expect(await height()).toBeGreaterThan(before * 1.3);
    await runPrimary(app);
    const out = await downloadResult(app);
    expect((await readPages(out.bytes))[0]).toContain('last year. Its night shift starts in autumn, when the second hall is finished');
    expectNoErrors(errors);
  });

  test('size, bold and colour can be changed', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    const title = await locate(bytes, 'Quarterly');
    await click(app, title, { count: 3 });
    await app.getByRole('textbox', { name: 'Font size in points' }).fill('40');
    await app.keyboard.press('Enter');
    await app.getByRole('button', { name: 'Text colour' }).click();
    const red600 = app.getByRole('button', { name: 'Colour #dc2626' });
    await red600.click();
    // Escape closes the menu first, and only then the text.
    await app.keyboard.press('Escape');
    await expect(red600).toBeHidden();
    await expect(app.getByTestId('text-editor')).toBeFocused();
    await click(app, await locate(bytes, 'Contact'), { count: 3 });
    await app.getByRole('button', { name: 'Bold' }).click();
    await expect(app.getByRole('button', { name: 'Bold' })).toHaveAttribute('aria-pressed', 'true');
    await runPrimary(app);
    const out = await downloadResult(app);
    expect((await readPages(out.bytes))[0]).toContain('Quarterly report');
    const page = await renderPage(out.bytes, 1, 2);
    let red = 0;
    for (let y = 50; y < 110; y += 0.5) for (let x = 60; x < 400; x += 0.5) if (page.pixel(x, y)[0] > 180 && page.pixel(x, y)[1] < 80) red++;
    expect(red).toBeGreaterThan(500);
    expectNoErrors(errors);
  });

  test('one click is enough to give a text another look', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await click(app, await locate(bytes, 'Contact'));
    await expect(app.getByTestId('caret')).toBeAttached();
    await app.getByRole('textbox', { name: 'Font size in points' }).fill('24');
    await app.keyboard.press('Enter');
    await app.getByRole('combobox', { name: 'Font' }).selectOption({ label: 'Cousine (like Courier New)' });
    // Shortcuts are for what is typed next.
    await app.keyboard.press('Control+End');
    await app.keyboard.press('Control+b');
    await app.keyboard.type(' Jr.');
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(await textByFont(out.bytes)).toMatchObject({ 'Cousine 24': 'Contact: Maria Lindqvist ', 'Cousine-Bold 24': 'Jr.' });
    expectNoErrors(errors);
  });

  test('letters that the font of the document lacks are written in a similar one', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await click(app, await locate(bytes, 'Maria'), { count: 3 });
    await app.keyboard.type('Contact: Привет, Zoë & Ωmega');
    await runPrimary(app);
    const out = await downloadResult(app);
    expect((await readPages(out.bytes))[0]).toContain('Contact: Привет, Zoë & Ωmega');
    expectNoErrors(errors);
  });

  test('texts can be moved, deleted and brought back', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    const contact = await locate(bytes, 'Contact');
    await click(app, contact);
    const grip = (await app.getByTestId('move-grip').boundingBox())!;
    await app.mouse.move(grip.x + 8, grip.y + 8);
    await app.mouse.down();
    await app.mouse.move(grip.x + 108, grip.y + 158, { steps: 6 });
    await app.mouse.up();
    await click(app, await locate(bytes, 'twelve'));
    await app.keyboard.press('Escape');
    await app.keyboard.press('Delete');
    await runPrimary(app);
    const out = await downloadResult(app);
    const text = (await readPages(out.bytes))[0];
    expect(text).toContain('Contact: Maria Lindqvist');
    expect(text).not.toContain('percent');
    const [before, after] = [await locate(bytes, 'Contact'), await locate(out.bytes, 'Contact')];
    expect(after.x - before.x).toBeGreaterThan(50);
    expect(after.y - before.y).toBeGreaterThan(80);

    // The changes are still there and can be taken back.
    await app.getByRole('button', { name: 'Back to editing' }).click();
    await expect(overlayOf(app)).toBeVisible();
    await app.getByRole('button', { name: 'Undo' }).click();
    await runPrimary(app);
    const again = await downloadResult(app);
    expect((await readPages(again.bytes))[0]).toContain('twelve percent');
    expect((await locate(again.bytes, 'Contact')).x).toBeCloseTo(after.x, 0);
    expectNoErrors(errors);
  });

  test('all places where something is found are replaced at once', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await app.keyboard.press('Control+f');
    await app.keyboard.type('northern');
    await expect(app.getByTestId('find-status')).toHaveText('1 of 3');
    await app.keyboard.press('Enter');
    await expect(app.getByTestId('find-status')).toHaveText('2 of 3');
    await app.getByRole('button', { name: 'Show replace' }).click();
    await app.getByRole('textbox', { name: 'Replace with' }).fill('southern');
    await app.getByRole('button', { name: 'Replace all' }).click();
    await runPrimary(app);
    const out = await downloadResult(app);
    const pages = await readPages(out.bytes);
    expect(pages.join(' ')).not.toContain('northern');
    expect(pages[0]).toContain('Sales in the southern region');
    expect(pages[1]).toContain('Our southern partners agree.');
    expectNoErrors(errors);
  });

  test('everything works with the keyboard alone', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await overlayOf(app).focus();
    await app.keyboard.press('Enter');
    await expect(app.getByText('Text selected: Quarterly report. Press Enter to edit it.')).toBeAttached();
    await app.keyboard.press('Tab');
    await app.keyboard.press('Enter');
    await expect(app.getByTestId('text-editor')).toBeFocused();
    await app.keyboard.press('End');
    await app.keyboard.type(' Really.');
    await app.keyboard.press('Control+s');
    const out = await downloadResult(app);
    expect((await readPages(out.bytes))[0]).toContain('twelve percent. Really.');
    expectNoErrors(errors);
  });
});

test.describe('changing the pictures of a document', () => {
  test('a picture can be moved, replaced and deleted', async ({ app, errors, extContext }) => {
    const bytes = await withPicture(extContext);
    await openInEditor(app, bytes, 'picture.pdf');
    await expect(app.getByTestId('page-picture')).toHaveCount(1);
    await app.waitForTimeout(400);
    await drag(app, { x: 200, y: 210 }, { x: 250, y: 410 });
    await runPrimary(app);
    const moved = await renderPage((await downloadResult(app)).bytes);
    expect(moved.pixel(100, 180)).toEqual([255, 255, 255]);
    expect(moved.pixel(200, 410)[0]).toBeGreaterThan(200);
    expect(moved.pixel(200, 410)[1]).toBeLessThan(60);

    await app.getByRole('button', { name: 'Back to editing' }).click();
    await click(app, { x: 200, y: 410 });
    const [chooser] = await Promise.all([app.waitForEvent('filechooser'), app.getByTestId('replace-picture').click()]);
    await chooser.setFiles({ name: 'blue.png', mimeType: 'image/png', buffer: await bluePng(app) });
    await app.waitForTimeout(300);
    await runPrimary(app);
    const replaced = await renderPage((await downloadResult(app)).bytes);
    expect(replaced.pixel(260, 410)[2]).toBeGreaterThan(200);
    expect(replaced.pixel(260, 410)[0]).toBeLessThan(80);

    await app.getByRole('button', { name: 'Back to editing' }).click();
    await click(app, { x: 260, y: 410 });
    await app.getByTestId('delete-selection').click();
    await runPrimary(app);
    const without = await renderPage((await downloadResult(app)).bytes);
    for (const [x, y] of [[100, 180], [200, 410], [260, 410]] as const) expect(without.pixel(x, y)).toEqual([255, 255, 255]);
    expectNoErrors(errors);
  });
});

/** A blue picture of 200 × 200 pixels. */
async function bluePng(app: Page): Promise<Buffer> {
  const url = await app.evaluate(() => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [200, 200];
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#2563eb';
    context.fillRect(0, 0, 200, 200);
    return canvas.toDataURL('image/png');
  });
  return Buffer.from(url.split(',')[1]!, 'base64');
}

test.describe('adding to a document', () => {
  test('text, shapes and undo', async ({ app, errors }) => {
    await openInEditor(app, await makeTextPdf({ pages: 2 }), 'form.pdf');
    await app.getByTestId('tool-text').click();
    await click(app, { x: 120, y: 250 });
    await app.keyboard.type('Approved by QA, проверено');
    await app.keyboard.press('Escape');
    await expect(app.getByTestId('editor-page').first().getByTestId('object-text')).toHaveCount(1);

    await app.getByTestId('tool-shapes').click();
    await drag(app, { x: 300, y: 300 }, { x: 420, y: 380 });
    const shape = app.getByTestId('editor-page').first().getByTestId('object-rect');
    await expect(shape).toHaveCount(1);
    await app.keyboard.press('Control+z');
    await expect(shape).toHaveCount(0);
    await app.keyboard.press('Control+Shift+z');
    await expect(shape).toHaveCount(1);
    // The frame can be taken hold of, but not while the next one is drawn.
    const edge = await onPage(app, { x: 360, y: 300 });
    const pointer = (): Promise<string> => overlayOf(app).evaluate((overlay, { x, y }) => {
      const { left, top } = overlay.getBoundingClientRect();
      return getComputedStyle(document.elementFromPoint(left + x, top + y)!).cursor;
    }, edge);
    await app.keyboard.press('Escape');
    expect(await pointer()).toBe('move');
    await app.getByTestId('tool-draw').click();
    expect(await pointer()).toBe('crosshair');
    await app.getByTestId('tool-edit').click();

    await runPrimary(app);
    const out = await downloadResult(app);
    expect(out.name).toBe('form-edited.pdf');
    const [text] = await readPages(out.bytes);
    expect(text).toContain('Approved by QA, проверено');
    expect(text).toContain('Page 1');
    const page = await renderPage(out.bytes, 1, 2);
    let red = 0;
    for (let x = 290; x < 310; x += 0.5) if (page.pixel(x, 340)[0] > 180 && page.pixel(x, 340)[1] < 100) red++;
    expect(red).toBeGreaterThan(0);
    expectNoErrors(errors);
  });

  test('markings follow the text, and links open their address', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await app.waitForTimeout(300);
    await app.getByTestId('tool-highlight').click();
    const word = await locate(bytes, 'twelve');
    await click(app, word);
    await app.getByTestId('kind-strike').click();
    await click(app, await locate(bytes, 'Contact'));
    await app.getByTestId('tool-link').click();
    const maria = await locate(bytes, 'Maria');
    await drag(app, { x: maria.x - 30, y: maria.y - 10 }, { x: maria.x + 80, y: maria.y + 10 });
    await expect(app.getByRole('textbox', { name: 'Opens' })).toBeFocused();
    // Without an address the link cannot be saved.
    await app.getByTestId('primary-action').click();
    await expect(app.getByText('This link does not open anything yet.', { exact: false })).toBeVisible();
    await app.getByRole('textbox', { name: 'Opens' }).fill('maria@example.com');
    await runPrimary(app);
    const out = await downloadResult(app);
    const page = await renderPage(out.bytes, 1, 2);
    const [r, g, b] = page.pixel(word.x - 1, word.y - 6);
    expect(r).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(180);
    expect(b).toBeLessThan(200);
    expect(Buffer.from(out.bytes).toString('latin1')).toMatch(/mailto:maria@example\.com|ObjStm/);
    expectNoErrors(errors);
  });

  test('pictures can be pasted and dropped', async ({ app, errors }) => {
    await openInEditor(app, await makeTextPdf({ pages: 1 }), 'form.pdf');
    await app.waitForTimeout(300);
    const png = (await bluePng(app)).toString('base64');
    const added = app.getByTestId('editor-page').first().getByTestId('object-image');
    await app.evaluate(async (base64) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'pasted.png', { type: 'image/png' }));
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, png);
    await expect(added).toHaveCount(1);
    const { x, y } = await onPage(app, { x: 120, y: 160 });
    await overlayOf(app).evaluate((overlay, [base64, left, top]) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'dropped.png', { type: 'image/png' }));
      const box = overlay.getBoundingClientRect();
      for (const type of ['dragover', 'drop']) overlay.dispatchEvent(new DragEvent(type, { dataTransfer: data, clientX: box.left + left, clientY: box.top + top, bubbles: true, cancelable: true }));
    }, [png, x, y] as const);
    await expect(added).toHaveCount(2);
    await runPrimary(app);
    const page = await renderPage((await downloadResult(app)).bytes);
    expect(page.pixel(120, 160)[2]).toBeGreaterThan(200);
    expect(page.pixel(120, 160)[0]).toBeLessThan(80);
    expectNoErrors(errors);
  });

  test('a signature is drawn and placed', async ({ app, errors }) => {
    await openInEditor(app, await makeTextPdf({ pages: 1 }), 'contract.pdf', 'sign');
    const pad = app.getByTestId('signature-pad');
    await expect(pad).toBeVisible();
    const box = (await pad.boundingBox())!;
    await app.mouse.move(box.x + 60, box.y + 120);
    await app.mouse.down();
    for (let i = 1; i <= 20; i++) await app.mouse.move(box.x + 60 + i * 15, box.y + 120 - Math.sin(i / 3) * 40);
    await app.mouse.up();
    await app.getByTestId('use-signature').click();
    const signature = app.getByTestId('editor-page').first().getByTestId('object-signature');
    await expect(signature).toHaveCount(1);
    const at = (await signature.boundingBox())!;
    const overlay = (await overlayOf(app).boundingBox())!;
    const place = (x: number, y: number) => [((at.x + x * at.width - overlay.x) / overlay.width) * 595, ((at.y + y * at.height - overlay.y) / overlay.height) * 842] as const;
    await expect(app.getByTestId('primary-action')).toHaveText('Save signed PDF');
    await runPrimary(app);
    const out = await downloadResult(app);
    expect(out.name).toBe('contract-signed.pdf');
    const page = await renderPage(out.bytes, 1, 2);
    let ink = 0;
    for (let x = 0; x <= 1; x += 0.01) for (let y = 0; y <= 1; y += 0.02) if (page.pixel(...place(x, y))[0] < 110) ink++;
    expect(ink).toBeGreaterThan(30);
    expectNoErrors(errors);
  });

  test('another document is only opened after a question when there are changes', async ({ app, errors }) => {
    await openInEditor(app, await makeTextPdf({ pages: 1 }), 'first.pdf');
    const other = { name: 'second.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await makeTextPdf({ pages: 3 })) };
    await click(app, { x: 90, y: 75 }, { count: 2 });
    await app.keyboard.type('Changed');
    const choose = async (): Promise<void> => {
      const [chooser] = await Promise.all([app.waitForEvent('filechooser'), app.getByRole('button', { name: 'Open another PDF' }).click()]);
      await chooser.setFiles(other);
    };
    await choose();
    const dialog = app.getByRole('dialog', { name: 'Open another PDF?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(app.getByTestId('text-editor')).toHaveValue(/Changed/);
    await choose();
    await dialog.getByRole('button', { name: 'Open it' }).click();
    await expect(app.getByText('second.pdf')).toBeVisible();
    await expect(app.getByTestId('page-count')).toHaveText('of 3');
    await expect(app.getByTestId('primary-action')).toBeDisabled();
    expectNoErrors(errors);
  });

  test('changes can be saved after the file was moved or deleted', async ({ app, errors }) => {
    const folder = mkdtempSync(join(tmpdir(), 'unique-pdf-moved-'));
    try {
      const path = join(folder, 'letter.pdf');
      writeFileSync(path, await makeTextPdf({ pages: 1 }));
      await openTool(app, 'edit');
      await app.setInputFiles('[data-testid=file-input]', path);
      await expect(app.getByTestId('page-text').first()).toBeAttached();
      await click(app, { x: 90, y: 75 }, { count: 2 });
      await app.keyboard.type('Changed');
      rmSync(path);
      await runPrimary(app);
      const out = await downloadResult(app);
      expect(out.name).toBe('letter-edited.pdf');
      expect((await readPages(out.bytes))[0]).toContain('Changed');
      expectNoErrors(errors);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
