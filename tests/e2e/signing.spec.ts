/** Signing where a form asks for it, and copies in which nothing can be changed any more. */
import { PDFArray, PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import type { Locator, Page } from '@playwright/test';
import { makeTextPdf } from '../helpers/fixtures';
import { renderPage } from '../helpers/pdfjs';
import { LANDLORD, TENANT, contract, locate, onPage, openInEditor, overlayOf, registration } from './editorHelpers';
import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test } from './fixtures';

async function open(app: Page, tool: 'edit' | 'sign'): Promise<void> {
  await openTool(app, tool);
  await addFiles(app, [pdfFile('contract.pdf', await contract())]);
  await expect(app.getByTestId('sign-place').first()).toBeAttached();
}

/** Draws a wave, as high as it is asked to be. */
async function draw(app: Page, height = 40): Promise<void> {
  const pad = app.getByTestId('signature-pad');
  await expect(pad).toBeVisible();
  // It slides in.
  await app.waitForTimeout(350);
  const box = (await pad.boundingBox())!;
  await app.mouse.move(box.x + 60, box.y + 100);
  await app.mouse.down();
  for (let i = 1; i <= 24; i++) await app.mouse.move(box.x + 60 + i * 14, box.y + 100 - Math.sin(i / 3) * height);
  await app.mouse.up();
  await app.getByTestId('use-signature').click();
  await expect(pad).toBeHidden();
}

/** Where something is on its page, in points: left, top, right and bottom. Measured at once, because pages may be moving. */
const areaOf = (item: Locator): Promise<number[]> =>
  item.evaluate((element) => {
    const [box, page] = [element.getBoundingClientRect(), element.closest('[data-page]')!.getBoundingClientRect()];
    return [box.left - page.left, box.top - page.top, box.right - page.left, box.bottom - page.top].map((pixels) => (pixels / page.width) * 612);
  });

function expectInside([x0, y0, x1, y1]: readonly number[], [left, top, right, bottom]: readonly number[]): void {
  // Frames and lines stick out a little.
  expect(x0).toBeGreaterThan(left! - 3);
  expect(y0).toBeGreaterThan(top! - 3);
  expect(x1).toBeLessThan(right! + 3);
  expect(y1).toBeLessThan(bottom! + 3);
}

async function inkIn(bytes: Uint8Array, page: number, [x0, y0, x1, y1]: readonly number[]): Promise<number> {
  const picture = await renderPage(bytes, page, 2);
  let ink = 0;
  for (let y = y0!; y < y1!; y += 0.5) for (let x = x0!; x < x1!; x += 0.5) if (Math.min(...picture.pixel(x, y).slice(0, 3)) < 120) ink++;
  return ink;
}

/** The names of the fields that a file still has. */
async function fieldsOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const fields = doc.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)?.lookupMaybe(PDFName.of('Fields'), PDFArray);
  return fields?.asArray().map((_, i) => String(fields.lookup(i, PDFDict).get(PDFName.of('T'))).replace(/[()]/g, '')) ?? [];
}

const place = (app: Page, page: number): Locator => overlayOf(app, page).getByTestId('sign-place');
const signature = (app: Page, page: number): Locator => overlayOf(app, page).getByTestId('object-signature');

test('a contract is signed where it asks for it', async ({ app, errors }) => {
  await open(app, 'sign');
  await draw(app);
  await expect(signature(app, 0)).toBeInViewport();
  expectInside(await areaOf(signature(app, 0)), TENANT);
  await expect(place(app, 0)).toHaveCount(0);

  const bar = app.getByTestId('context-bar');
  await expect(bar).toContainText('1 of 2 signed');
  await bar.getByRole('button', { name: 'Show where to sign' }).click();
  await expect(place(app, 2)).toBeInViewport();
  await expect(place(app, 2)).toBeFocused();
  // It was drawn before, so nobody has to do it again.
  await app.keyboard.press('Enter');
  await expect(signature(app, 2)).toHaveCount(1);
  expectInside(await areaOf(signature(app, 2)), LANDLORD);
  await expect(bar.getByRole('button', { name: 'Show where to sign' })).toBeHidden();

  await runPrimary(app);
  const { name, bytes } = await downloadResult(app);
  expect(name).toBe('contract-signed.pdf');
  expect(await inkIn(bytes, 1, TENANT)).toBeGreaterThan(300);
  expect(await inkIn(bytes, 3, LANDLORD)).toBeGreaterThan(300);
  // The rest of the form is still there.
  expect(await fieldsOf(bytes)).toEqual(['name']);
  expectNoErrors(errors);
});

test('a signature in a form can be taken back and drawn again', async ({ app, errors }) => {
  await open(app, 'edit');
  await app.getByRole('button', { name: 'Sign here: Tenant' }).click();
  await draw(app);
  await expect(signature(app, 0)).toHaveCount(1);
  await app.keyboard.press('ControlOrMeta+z');
  await expect(signature(app, 0)).toHaveCount(0);
  await expect(place(app, 0)).toBeVisible();
  await app.keyboard.press('ControlOrMeta+y');
  await expect(place(app, 0)).toHaveCount(0);

  const [, top, , bottom] = await areaOf(signature(app, 0));
  await app.getByRole('button', { name: 'Draw again' }).click();
  await draw(app, 6);
  await expect(signature(app, 0)).toHaveCount(1);
  const flat = await areaOf(signature(app, 0));
  expectInside(flat, TENANT);
  expect(flat[3]! - flat[1]!).toBeLessThan(0.7 * (bottom! - top!));

  await app.keyboard.press('Delete');
  await expect(signature(app, 0)).toHaveCount(0);
  await expect(place(app, 0)).toBeVisible();
  // Elsewhere, the signature goes where someone is looking.
  await app.getByRole('button', { name: 'Page 2', exact: true }).click();
  await expect(overlayOf(app, 1)).toBeInViewport();
  await app.waitForTimeout(600);
  await app.getByTestId('tool-signature').click();
  await expect(signature(app, 1)).toBeInViewport();
  expectNoErrors(errors);
});

test('places to sign are not in the way of other tools', async ({ app }) => {
  await open(app, 'edit');
  const button = place(app, 0);
  await button.scrollIntoViewIfNeeded();
  await app.getByTestId('tool-text').click();
  const box = (await button.boundingBox())!;
  await app.mouse.click(box.x + 20, box.y + 14);
  await app.keyboard.type('J. Smith');
  await expect(app.getByTestId('signature-pad')).toBeHidden();
  await app.keyboard.press('Escape');
  await expect(app.getByTestId('object-text')).toHaveCount(1);
  // Someone who writes a name there has signed, too.
  await expect(button).toHaveCount(0);
});

test('a final copy shows the answers but is no form any more', async ({ app, errors }) => {
  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('registration.pdf', await registration())]);
  await app.getByRole('textbox', { name: 'Full name' }).first().click();
  await app.keyboard.type('Maria Lindqvist');
  await app.getByRole('button', { name: 'More ways to save' }).click();
  await expect(app.getByText(/^In this copy, the form and its answers become part of the page/)).toBeVisible();
  await app.getByRole('button', { name: 'Save final copy' }).click();
  const { name, bytes } = await downloadResult(app);
  expect(name).toBe('registration-final.pdf');
  expect(await fieldsOf(bytes)).toEqual([]);
  for (const page of [1, 2]) expect(await inkIn(bytes, page, [74, 74, 200, 90])).toBeGreaterThan(200);

  // The document itself is still a form, and can be saved as one.
  await app.getByRole('button', { name: 'Back to editing' }).click();
  await expect(app.getByRole('textbox', { name: 'Full name' }).first()).toHaveValue('Maria Lindqvist');
  await runPrimary(app);
  const edited = await downloadResult(app);
  expect(edited.name).toBe('registration-edited.pdf');
  expect(await fieldsOf(edited.bytes)).toContain('name');
  expectNoErrors(errors);
});

test('a final copy needs no other change', async ({ app }) => {
  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('registration.pdf', await registration())]);
  await expect(app.getByTestId('primary-action')).toBeDisabled();
  await app.getByRole('button', { name: 'More ways to save' }).click();
  await app.getByRole('button', { name: 'Save final copy' }).click();
  expect(await fieldsOf((await downloadResult(app)).bytes)).toEqual([]);
});

test('there is no other way to save without a form or notes', async ({ app }) => {
  await openInEditor(app, await makeTextPdf({ pages: 1 }));
  await expect(app.getByRole('button', { name: 'More ways to save' })).toHaveCount(0);
});

test('undo shows what it changes', async ({ app }) => {
  const report = await makeTextPdf({ pages: 6 });
  await openInEditor(app, report);
  const at = await onPage(app, await locate(report, 'Page 1'));
  await overlayOf(app).click({ position: at });
  await app.keyboard.press('Escape');
  await app.keyboard.press('Shift+ArrowDown');
  await app.getByRole('button', { name: 'Page 6' }).click();
  await expect(overlayOf(app, 5)).toBeInViewport();
  await app.waitForTimeout(600);
  await expect(overlayOf(app)).not.toBeInViewport();
  await app.getByRole('button', { name: 'Undo' }).click();
  await expect(overlayOf(app)).toBeInViewport();
});
