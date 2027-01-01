/** What other apps have put above a page: comments, markings, stamps and links. */
import { PDFDocument } from '@cantoo/pdf-lib';
import type { Page } from '@playwright/test';
import { annotationsOf, entryOf, kindsOf } from '../helpers/notes';
import { renderPage } from '../helpers/pdfjs';
import { PAYMENT, click, drag, locate, openInEditor, overlayOf, readPages, reviewed, wordsIn } from './editorHelpers';
import { downloadResult, expect, expectNoErrors, runPrimary, test } from './fixtures';

const bar = (app: Page) => app.getByTestId('context-bar');
const note = (app: Page, kind: string) => overlayOf(app).locator(`[data-testid=page-note][data-kind=${kind}]`);
async function save(app: Page): Promise<{ bytes: Uint8Array; doc: PDFDocument }> {
  await runPrimary(app);
  const { bytes } = await downloadResult(app);
  return { bytes, doc: await PDFDocument.load(bytes, { updateMetadata: false }) };
}

test('a comment is read with its answers, and deleted with them', async ({ app, errors }) => {
  await openInEditor(app, await reviewed());
  await click(app, { x: 430, y: 142 });
  await expect(bar(app)).toContainText('Comment');
  const words = bar(app).getByRole('button', { name: /Is this still right/ });
  await expect(words).toContainText('Anna');
  await words.click();
  const thread = app.getByRole('group', { name: 'Whole comment' });
  await expect(thread).toContainText('I thought that we had agreed on sixty.');
  await expect(thread).toContainText('Ben');
  await expect(thread).toContainText('Only until May.');
  await app.keyboard.press('Escape');
  await expect(thread).toBeHidden();
  await app.getByTestId('delete-selection').click();
  await expect(note(app, 'comment')).toHaveCount(0);
  await app.keyboard.press('Control+z');
  await expect(note(app, 'comment')).toHaveCount(1);
  await app.keyboard.press('Delete');

  const { doc } = await save(app);
  expect(kindsOf(doc)).toEqual(['Link', 'Highlight', 'Square', 'Stamp']);
  expectNoErrors(errors);
});

test('a stamp is moved and made bigger', async ({ app, errors }) => {
  await openInEditor(app, await reviewed());
  await drag(app, { x: 430, y: 367 }, { x: 330, y: 267 });
  await expect(bar(app)).toContainText('Stamp');
  // The lower right corner goes away from the upper left one.
  await drag(app, { x: 380, y: 292 }, { x: 480, y: 342 });
  const { bytes, doc } = await save(app);
  const stamp = annotationsOf(doc).at(-1)!;
  expect(entryOf(stamp, 'Rect')!.match(/[\d.]+/g)!.map((v) => Math.round(Number(v) / 2) * 2)).toEqual([280, 450, 480, 550]);
  const picture = await renderPage(bytes, 1, 1);
  expect(picture.pixel(470, 330)[0]).toBeGreaterThan(180);
  expect(picture.pixel(470, 330)[1]).toBeLessThan(60);
  expect([...picture.pixel(470, 380)].slice(0, 3)).toEqual([255, 255, 255]);
  expectNoErrors(errors);
});

test('a link gets another address, from the words that it is on', async ({ app, errors }) => {
  const bytes = await reviewed();
  await openInEditor(app, bytes);
  await click(app, await locate(bytes, 'manual'));
  // The frame around the line and the link do not keep anyone from changing the words.
  await expect(app.getByTestId('caret')).toBeAttached();
  await bar(app).getByRole('button', { name: 'Select this link' }).click();
  const address = bar(app).getByLabel('Opens');
  await expect(address).toHaveValue('https://example.com/manual');
  await address.fill('not an address');
  await expect(bar(app)).toContainText('This is not a web or email address.');
  await click(app, { x: 200, y: 600 });
  await runPrimary(app);
  await expect(app.getByText('This link does not open anything yet. Enter a web or email address, or delete the link.')).toBeVisible();
  await expect(address).toHaveValue('not an address');
  await address.fill('example.org/handbook');
  const { doc } = await save(app);
  const [link] = annotationsOf(doc);
  expect(entryOf(link!, 'A')).toContain('https://example.org/handbook');
  expectNoErrors(errors);
});

test('a marking stays on its words while the line around it changes', async ({ app, errors }) => {
  const bytes = await reviewed();
  await openInEditor(app, bytes);
  await click(app, await locate(bytes, 'due'));
  await app.keyboard.press('Home');
  await app.keyboard.type('Please note: ');
  await expect(app.getByTestId('text-editor')).toHaveValue(`Please note: ${PAYMENT}`);
  await app.waitForTimeout(600);
  // In the middle of its words, the caret is in the marking.
  await app.keyboard.press('End');
  for (let i = 0; i < 6; i++) await app.keyboard.press('ArrowLeft');
  await expect(bar(app).getByRole('button', { name: 'Select this highlight' })).toBeVisible();
  await app.keyboard.press('Home');
  await expect(bar(app).getByRole('button', { name: 'Select this highlight' })).toBeHidden();
  const { bytes: saved, doc } = await save(app);
  expect((await readPages(saved))[0]).toContain(`Please note: ${PAYMENT}`);
  const [left, , right] = wordsIn(`Please note: ${PAYMENT}`, 'thirty days', 640);
  const rect = entryOf(annotationsOf(doc)[1]!, 'Rect')!.match(/[\d.]+/g)!.map(Number);
  expect(rect[0]).toBeCloseTo(left, 0);
  expect(rect[2]).toBeCloseTo(right, 0);
  expectNoErrors(errors);
});

test('the keyboard reaches notes and changes them', async ({ app, errors }) => {
  await openInEditor(app, await reviewed());
  await overlayOf(app).focus();
  const news = app.locator('[role=status]').filter({ hasText: 'selected' });
  await app.keyboard.press('Enter');
  // From top to bottom: the frame around the line, then the line.
  await expect(news).toHaveText('Rectangle selected.');
  await app.keyboard.press('Tab');
  await expect(news).toContainText('Text selected: Read the manual');
  await app.keyboard.press('Tab');
  await expect(news).toHaveText('Link selected: https://example.com/manual. Press Enter to change its address.');
  await app.keyboard.press('Enter');
  const address = bar(app).getByLabel('Opens');
  await expect(address).toBeFocused();
  await app.keyboard.press('Control+a');
  await app.keyboard.type('help@example.org');
  await app.keyboard.press('Enter');
  await expect(overlayOf(app)).toBeFocused();
  await app.keyboard.press('Shift+Tab');
  await app.keyboard.press('Shift+Tab');
  await expect(news).toHaveText('Rectangle selected.');
  await app.keyboard.press('Shift+ArrowDown');
  await app.keyboard.press('Delete');
  await app.keyboard.press('Control+z');
  await expect(news).toHaveText('Rectangle selected.');
  const { doc } = await save(app);
  const [link, , , , , frame] = annotationsOf(doc);
  expect(entryOf(link!, 'A')).toContain('mailto:help@example.org');
  expect(entryOf(frame!, 'Rect')!.match(/[\d.]+/g)!.map(Number)).toEqual([60, 678, 400, 712]);
  expectNoErrors(errors);
});
