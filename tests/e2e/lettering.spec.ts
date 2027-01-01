/** Words in scripts that neither the document nor the extension has a font for. */
import type { Page } from '@playwright/test';
import { renderPage } from '../helpers/pdfjs';
import { REPORT, click, locate, openInEditor, print, readPages } from './editorHelpers';
import { downloadResult, expect, expectNoErrors, runPrimary, test } from './fixtures';

const dialogOf = (app: Page) => app.getByRole('dialog');

/** The edges of everything dark in a part of the first page, in points from the top left. */
async function inkIn(bytes: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number]): Promise<[left: number, top: number, right: number, bottom: number]> {
  const page = await renderPage(bytes, 1, 2);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let y = y0; y < y1; y += 0.5) {
    for (let x = x0; x < x1; x += 0.5) {
      if (page.pixel(x, y)[0] < 128) [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
    }
  }
  return [left, top, right, bottom];
}

test.describe('words that no font can write', () => {
  test('are drawn and added where they are typed, and can be changed', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await app.getByTestId('tool-text').click();
    await click(app, { x: 100, y: 500 });
    // The first letter opens the dialog, and the next ones get into it.
    await app.keyboard.type('আমার সোনার বাংলা');
    const words = dialogOf(app).getByRole('textbox', { name: 'Text', exact: true });
    await expect(words).toHaveValue('আমার সোনার বাংলা');
    await expect(words).toBeFocused();
    await expect(dialogOf(app)).toContainText('None of the included fonts has “আ”.');
    await expect(dialogOf(app).getByRole('button', { name: 'Leave out' })).toHaveCount(0);
    await dialogOf(app).getByRole('textbox', { name: 'Font size in points' }).fill('30');
    await dialogOf(app).getByRole('button', { name: 'Add picture' }).click();
    await expect(dialogOf(app)).toHaveCount(0);

    const picture = app.getByTestId('editor-page').first().locator('svg image');
    const width = (): Promise<number> => picture.evaluate((image) => Number(image.getAttribute('width')));
    const long = await width();
    expect(long).toBeGreaterThan(120);
    await app.keyboard.press('Enter');
    await expect(words).toHaveValue('আমার সোনার বাংলা');
    await words.fill('বাংলা');
    await dialogOf(app).getByRole('button', { name: 'Change text' }).click();
    await expect.poll(width).toBeLessThan(long / 2);
    await app.keyboard.press('Control+z');
    await expect.poll(width).toBe(long);

    await runPrimary(app);
    const out = await downloadResult(app);
    const [left, top, right, bottom] = await inkIn(out.bytes, [60, 440, 560, 560]);
    expect(Math.abs(left - 100)).toBeLessThan(4);
    expect(Math.abs(right - left - long)).toBeLessThan(6);
    // The line is around the place of the click.
    expect(top).toBeGreaterThan(460);
    expect(bottom).toBeLessThan(530);
    expect((await readPages(out.bytes))[0]).toBe((await readPages(bytes))[0]);
    expectNoErrors(errors);
  });

  test('can be left out, or given up', async ({ app, errors, extContext }) => {
    const bytes = await print(extContext, REPORT);
    await openInEditor(app, bytes);
    await click(app, await locate(bytes, 'Lindqvist'));
    await app.keyboard.press('End');
    const field = app.getByTestId('text-editor');
    await app.keyboard.type('.');
    await app.keyboard.insertText(' Party 🎉 tonight');
    await expect(dialogOf(app)).toContainText('“🎉”');
    await app.keyboard.press('Escape');
    await expect(dialogOf(app)).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Contact: Maria Lindqvist.');
    await app.keyboard.insertText(' Party 🎉 tonight');
    await dialogOf(app).getByRole('button', { name: 'Leave out “🎉”' }).click();
    await expect(field).toHaveValue('Contact: Maria Lindqvist. Party  tonight');
    await expect(field).toBeFocused();
    await app.keyboard.type('!');
    await expect(field).toHaveValue('Contact: Maria Lindqvist. Party  tonight!');
    expectNoErrors(errors);
  });
});
