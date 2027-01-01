import type { Locator, Page } from '@playwright/test';
import { addFiles, downloadResult, expect, expectNoErrors, holdReads, openTool, pdfFile, test, waitForPages } from './fixtures';
import { makeTextPdf } from '../helpers/fixtures';
import { ALL_PERMISSIONS, protectPdf } from '../../src/pdf/engines/security';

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

  test('Tab passes the positions of a watermark that is repeated everywhere', async ({ app, errors }) => {
    await openTool(app, 'watermark');
    await addFiles(app, await onePage());
    const repeat = app.getByRole('switch', { name: 'Repeat across page' });
    await app.getByRole('slider', { name: 'Rotation' }).focus();
    await app.keyboard.press('Tab');
    await expect(app.getByRole('radio', { name: 'center', exact: true })).toBeFocused();
    await app.keyboard.press('Tab');
    await expect(repeat).toBeFocused();
    await app.keyboard.press('Space');
    await app.getByRole('slider', { name: 'Rotation' }).focus();
    await app.keyboard.press('Tab');
    await expect(repeat).toBeFocused();
    expectNoErrors(errors);
  });

  test.describe('the focus is never dropped', () => {
    /** Expects the focus to be somewhere in the page, with the given control next in line. */
    async function expectNext(app: Page, control: Locator): Promise<void> {
      await expect.poll(() => app.evaluate(() => document.activeElement === document.body)).toBe(false);
      await app.keyboard.press('Tab');
      await expect(control).toBeFocused();
    }
    const enter = (control: Locator) => control.press('Enter');

    test('when a job starts, ends or is cancelled', async ({ app, errors }) => {
      const primary = app.getByTestId('primary-action');
      await openTool(app, 'compress');
      await addFiles(app, await onePage());
      await expect(primary).toBeEnabled();
      const release = await holdReads(app);
      await enter(primary);
      const cancel = app.getByRole('button', { name: 'Cancel' });
      await expectNext(app, cancel);
      await enter(cancel);
      await expectNext(app, primary);
      await enter(primary);
      await release();
      // The title is read out, and the first button follows.
      await expect(app.getByRole('heading', { name: 'Compression finished' })).toBeFocused();
      await expectNext(app, app.getByTestId('download-button'));
      await enter(app.getByRole('button', { name: 'Back to options' }));
      await expectNext(app, primary);
      await enter(primary);
      await downloadResult(app);
      await enter(app.getByTestId('start-over'));
      await expectNext(app, app.getByRole('button', { name: 'Choose file' }));
      expectNoErrors(errors);
    });

    test('when files are moved to an end of the list or removed', async ({ app, errors }) => {
      await openTool(app, 'merge');
      await addFiles(app, await Promise.all(['a.pdf', 'b.pdf', 'c.pdf'].map(async (name) => pdfFile(name, await makeTextPdf({ pages: 1 })))));
      const tiles = app.getByTestId('file-tile');
      const later = app.getByRole('button', { name: 'Move a.pdf later' });
      await later.focus();
      for (const position of [1, 2, 2]) {
        await app.keyboard.press('Enter');
        await expect(tiles.nth(position)).toContainText('a.pdf');
        await expect(later).toBeFocused();
      }
      await enter(app.getByRole('button', { name: 'Remove b.pdf' }));
      await expect(tiles.filter({ hasText: 'c.pdf' })).toBeFocused();
      await enter(app.getByRole('button', { name: 'Remove a.pdf' }));
      await expect(tiles.filter({ hasText: 'c.pdf' })).toBeFocused();
      await enter(app.getByRole('button', { name: 'Remove c.pdf' }));
      await expectNext(app, app.getByRole('button', { name: 'Choose files' }));
      expectNoErrors(errors);
    });

    test('when pages are deleted one by one', async ({ app, errors }) => {
      await openTool(app, 'organize');
      await addFiles(app, [pdfFile('doc.pdf', await makeTextPdf({ pages: 3 }))]);
      await waitForPages(app, 3);
      for (const next of [1, 0]) {
        await enter(app.getByRole('button', { name: 'Delete page 2' }));
        await expect(app.getByTestId('page-card').nth(next)).toBeFocused();
      }
      expectNoErrors(errors);
    });
  });

  test.describe('the password question', () => {
    const locked = async (name: string, password: string) =>
      pdfFile(name, await protectPdf({ bytes: await makeTextPdf({ pages: 1 }), name }, { userPassword: password, permissions: ALL_PERMISSIONS }));

    test('stays with a file until its password is right', async ({ app, errors }) => {
      const dialog = app.getByRole('dialog');
      const field = dialog.getByLabel('Password');
      await openTool(app, 'merge');
      await addFiles(app, [await locked('alpha.pdf', 'one')]);
      await expect(dialog).toContainText('“alpha.pdf” is protected.');
      await addFiles(app, [await locked('beta.pdf', 'two')]);
      await expect(app.getByText('Password required')).toHaveCount(3); // both files and the question
      const release = await holdReads(app);
      await field.fill('wrong');
      await field.press('Enter');
      await expect(dialog.getByRole('button', { name: 'Open' })).toBeDisabled();
      await expect(dialog).toContainText('“alpha.pdf” is protected.');
      await release();
      await expect(dialog.getByRole('alert')).toHaveText('Incorrect password. Try again.');
      await expect(dialog).toContainText('“alpha.pdf” is protected.');
      await expect(field).toHaveValue('');
      await expect(field).toBeFocused();
      await app.keyboard.type('one');
      await app.keyboard.press('Enter');
      await expect(dialog).toContainText('“beta.pdf” is protected.');
      await expect(field).toBeFocused();
      await app.keyboard.type('two');
      await app.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(app.getByTestId('primary-action')).toHaveText('Merge 2 files');
      expect(await app.evaluate(() => document.activeElement === document.body)).toBe(false);
      expectNoErrors(errors);
    });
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
