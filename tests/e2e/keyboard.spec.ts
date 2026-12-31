import type { Locator } from '@playwright/test';
import { addFiles, expect, expectNoErrors, openTool, pdfFile, test, waitForPages } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';

const onePage = async () => [pdfFile('doc.pdf', await makeTextPdf({ pages: 1 }))];

test.describe('keyboard', () => {
  test('Space ticks a page, as it does any other checkbox', async ({ app, errors }) => {
    await openTool(app, 'extract');
    await addFiles(app, [pdfFile('twelve.pdf', await makeTextPdf({ pages: 12 }))]);
    await waitForPages(app, 12);
    const card = app.getByTestId('page-card').nth(1);
    await card.focus();
    for (const checked of ['true', 'false']) {
      await app.keyboard.press('Space');
      await expect(card).toHaveAttribute('aria-checked', checked);
    }
    expect(await app.evaluate(() => window.scrollY)).toBe(0);
    expectNoErrors(errors);
  });

  test.describe('arrow keys move the focus together with the choice', () => {
    /** Presses `key` on the chosen option and expects the option `by` places further to be chosen, focused and the only tab stop. */
    async function expectMove(options: Locator, key: string, by: number, state = 'aria-checked'): Promise<void> {
      const chosen = () => options.evaluateAll((els, attr) => els.map((el) => el.getAttribute(attr)).indexOf('true'), state);
      const from = await chosen();
      const to = (from + by + (await options.count())) % (await options.count());
      await options.nth(from).focus();
      await options.page().keyboard.press(key);
      await expect.poll(chosen).toBe(to);
      await expect(options.nth(to)).toBeFocused();
      expect(await options.evaluateAll((els) => els.flatMap((el, i) => ((el as HTMLElement).tabIndex === 0 ? [i] : [])))).toEqual([to]);
    }

    test('in a row of options', async ({ app, errors }) => {
      await openTool(app, 'extract');
      await addFiles(app, await onePage());
      const options = app.getByRole('radiogroup', { name: 'Output' }).getByRole('radio');
      await expectMove(options, 'ArrowRight', 1);
      await app.keyboard.press('Space'); // confirms the new choice, not the old one
      await expectMove(options, 'ArrowRight', 1);
      await expectMove(options, 'ArrowLeft', -1);
      expectNoErrors(errors);
    });

    test('in the grid of positions, where ↑ and ↓ move by a row', async ({ app, errors }) => {
      await openTool(app, 'watermark');
      await addFiles(app, await onePage());
      const options = app.getByRole('radiogroup', { name: 'Position' }).getByRole('radio');
      await expectMove(options, 'ArrowDown', 3);
      await expectMove(options, 'ArrowLeft', -1);
      await expectMove(options, 'ArrowDown', 3);
      expectNoErrors(errors);
    });

    test('in the category tabs on the home screen', async ({ app, errors }) => {
      const tabs = app.getByRole('tablist', { name: 'Filter by category' }).getByRole('tab');
      await expectMove(tabs, 'ArrowLeft', -1, 'aria-selected');
      await expectMove(tabs, 'ArrowRight', 1, 'aria-selected');
      expectNoErrors(errors);
    });

    test('in the theme switch', async ({ app, errors }) => {
      try {
        const options = app.getByRole('radiogroup', { name: 'Theme' }).first().getByRole('radio');
        await expectMove(options, 'ArrowRight', 1);
        await expectMove(options, 'ArrowRight', 1);
        expectNoErrors(errors);
      } finally {
        await app.evaluate(() => chrome.storage.local.remove('settings'));
      }
    });
  });

  test('Tab goes from the watermark type to “Choose image”', async ({ app, errors }) => {
    await openTool(app, 'watermark');
    await addFiles(app, await onePage());
    await app.getByRole('radio', { name: 'Image' }).click();
    await app.keyboard.press('Tab');
    await expect(app.getByRole('button', { name: 'Choose image' })).toBeFocused();
    expectNoErrors(errors);
  });

  test('Enter that accepts composed text does not run a command', async ({ app, errors }) => {
    await app.keyboard.press('Control+K');
    const input = app.getByTestId('command-input');
    await input.fill('merge');
    await input.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
    await expect(input).toBeVisible();
    await app.keyboard.press('Enter');
    await expect(app.locator('h1')).toHaveText('Merge PDF');
    expectNoErrors(errors);
  });
});
