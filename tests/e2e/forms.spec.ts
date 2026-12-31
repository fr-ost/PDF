/** Filling in the form fields of a document, on the page itself. */
import type { Locator, Page } from '@playwright/test';
import { PDFDocument } from '@cantoo/pdf-lib';
import { FormReader } from '@/pdf/forms/fields';
import { FontStore } from '@/pdf/text/content';
import { FLAG, makeForm, ordered, script, string } from '../helpers/forms';
import { renderPage } from '../helpers/pdfjs';
import { loadCMap } from '../helpers/textEngine';
import { click, drag, onPage, overlayOf, registration } from './editorHelpers';
import { addFiles, downloadResult, expect, expectNoErrors, openTool, pdfFile, runPrimary, test } from './fixtures';

async function openForm(app: Page): Promise<void> {
  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('registration.pdf', await registration())]);
  await expect(app.getByRole('textbox', { name: 'Full name' }).first()).toBeAttached();
}

const named = (app: Page, name: string): Locator => app.getByRole('textbox', { name, exact: true }).first();

async function save(app: Page): Promise<Uint8Array> {
  await app.getByRole('button', { name: 'Save PDF' }).click();
  return (await downloadResult(app)).bytes;
}

async function answersOf(bytes: Uint8Array): Promise<Record<string, readonly string[]>> {
  const doc = await PDFDocument.load(bytes);
  const reader = new FormReader(doc, new FontStore(loadCMap));
  const answers: Record<string, readonly string[]> = {};
  for (let page = 0; page < doc.getPageCount(); page++) for (const { field } of await reader.page(page)) answers[field.name] = field.value;
  return answers;
}

/** Number of dark or coloured pixels in an area of a page, given in points from the top left. */
async function inkIn(bytes: Uint8Array, page: number, [x0, y0, x1, y1]: [number, number, number, number]): Promise<number> {
  const picture = await renderPage(bytes, page, 2);
  let ink = 0;
  for (let y = y0; y < y1; y += 0.5) for (let x = x0; x < x1; x += 0.5) if (Math.min(...picture.pixel(x, y).slice(0, 3)) < 120) ink++;
  return ink;
}

test('a form can be filled in with mouse and keyboard, and saved', async ({ app, errors }) => {
  await openForm(app);
  await named(app, 'Full name').click();
  await app.keyboard.type('Žofie Nováková');
  await app.keyboard.press('Tab');
  await app.keyboard.type('Two lines\nof text');
  await app.keyboard.press('Tab');
  // Only as many as there are cells.
  await app.keyboard.type('1234567');
  await app.keyboard.press('Tab');
  await app.keyboard.press('Space');
  await app.getByRole('radio', { name: 'Size: M' }).click();
  await app.getByRole('combobox', { name: 'Country' }).selectOption({ label: 'Finland' });
  await app.getByRole('listbox', { name: 'Languages' }).selectOption([{ label: 'Bangla' }, { label: 'Finnish' }]);
  // The second page shows the same name.
  await app.getByRole('button', { name: 'Page 2, changed' }).click();
  await expect(app.locator('[data-page="1"]').getByRole('textbox', { name: 'Full name' })).toHaveValue('Žofie Nováková');

  const bytes = await save(app);
  expect(await answersOf(bytes)).toEqual({
    name: ['Žofie Nováková'], about: ['Two lines\nof text'], code: ['123456'], news: ['Yes'], size: ['M'], country: ['FI'], languages: ['Bangla', 'Finnish'], number: ['4711'], grade: ['B'], pin: [], town: [],
  });
  for (const page of [1, 2]) expect(await inkIn(bytes, page, [74, 74, 200, 90])).toBeGreaterThan(200);
  expect(await inkIn(bytes, 1, [112, 288, 126, 302])).toBeGreaterThan(200);
  expect(await inkIn(bytes, 1, [152, 288, 166, 302])).toBeLessThan(150);
  expectNoErrors(errors);
});

test('fields that nobody may change are only shown', async ({ app }) => {
  await openForm(app);
  await expect(named(app, 'Number')).toHaveValue('4711');
  await expect(named(app, 'Number')).toBeDisabled();
  // The page already shows this one, so the control must not write over it.
  await expect(app.getByRole('listbox', { name: 'Grade' })).toHaveCSS('opacity', '0');
  await expect(app.getByLabel('PIN')).toBeDisabled();
  await expect(app.getByTitle('Passwords are never saved in a PDF.')).toBeVisible();
});

test('an answer does not move when the page takes it over', async ({ app }) => {
  await openForm(app);
  /** The rows and columns of the screen that a text in an area covers. */
  const extent = async (area: { x: number; y: number; width: number; height: number }): Promise<number[]> => {
    const shot = await app.screenshot({ clip: area, scale: 'css' });
    return app.evaluate(async (url) => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const { data, width } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      const [xs, ys]: [number[], number[]] = [[], []];
      for (let i = 0; i < data.length; i += 4) {
        if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) > 110) continue;
        xs.push((i / 4) % width);
        ys.push(Math.floor(i / 4 / width));
      }
      return [xs, ys].flatMap((list) => [Math.min(...list), Math.max(...list)]);
    }, `data:image/png;base64,${shot.toString('base64')}`);
  };
  for (const [name, text] of [['Full name', 'Hxgh with room'], ['About you', 'Hxgh and\nmore below it']] as const) {
    const field = named(app, name);
    await field.click();
    await app.keyboard.type(text);
    await app.waitForTimeout(700);
    const box = (await field.boundingBox())!;
    // Without the frame, and without the caret at the end.
    const area = { x: Math.round(box.x) + 5, y: Math.round(box.y) + 4, width: Math.round(box.width) - 10, height: Math.round(box.height) - 8 };
    await app.keyboard.press('Home');
    const typed = await extent(area);
    await app.keyboard.press('Escape');
    await app.waitForTimeout(100);
    const drawn = await extent(area);
    for (const [i, value] of drawn.entries()) expect(Math.abs(value - typed[i]!), `${name}: ${typed.join()} and ${drawn.join()}`).toBeLessThanOrEqual(1.5);
  }
});

test('undo and redo go through the answers and to their fields', async ({ app }) => {
  await openForm(app);
  await named(app, 'Full name').click();
  await app.keyboard.type('Ann');
  await app.getByRole('checkbox', { name: 'Newsletter' }).click();
  await app.keyboard.press('Control+z');
  await expect(app.getByRole('checkbox', { name: 'Newsletter' })).not.toBeChecked();
  await app.keyboard.press('Control+z');
  await expect(named(app, 'Full name')).toHaveValue('');
  await expect(named(app, 'Full name')).toBeFocused();
  await app.keyboard.press('Control+y');
  await expect(named(app, 'Full name')).toHaveValue('Ann');
  await app.keyboard.press('Control+y');
  await expect(app.getByRole('checkbox', { name: 'Newsletter' })).toBeChecked();
  // The button keeps the keyboard, and what has changed comes into sight.
  await app.getByRole('button', { name: 'Page 4' }).click();
  await expect(app.getByRole('checkbox', { name: 'Newsletter' })).not.toBeInViewport();
  const undo = app.getByRole('button', { name: 'Undo' });
  await undo.focus();
  await app.keyboard.press('Enter');
  await expect(app.getByRole('checkbox', { name: 'Newsletter' })).toBeInViewport();
  await expect(app.getByRole('checkbox', { name: 'Newsletter' })).not.toBeChecked();
  await expect(undo).toBeFocused();
});

test('Escape gives the keyboard back to the page', async ({ app }) => {
  await openForm(app);
  await named(app, 'Full name').click();
  await app.keyboard.type('tv');
  await expect(named(app, 'Full name')).toHaveValue('tv');
  await app.keyboard.press('Escape');
  await expect(overlayOf(app)).toBeFocused();
  await app.keyboard.press('t');
  await expect(app.getByTestId('tool-text')).toHaveAttribute('aria-pressed', 'true');
});

test('a page stays while someone types in one of its fields', async ({ app }) => {
  await openForm(app);
  await named(app, 'Full name').click();
  await app.keyboard.type('An');
  await app.getByTestId('pages').evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }));
  await expect(app.locator('[data-page="3"]')).toBeInViewport();
  await app.waitForTimeout(300);
  await app.keyboard.type('n');
  await expect(named(app, 'Full name')).toHaveValue('Ann');
});

test('fields are not in the way of other tools or of what lies on them', async ({ app }) => {
  await openForm(app);
  await app.getByTestId('tool-draw').click();
  await drag(app, { x: 90, y: 82 }, { x: 250, y: 82 });
  await expect(app.getByTestId('object-draw')).toHaveCount(1);
  // The drawing lies on the field and can be taken hold of there.
  await app.getByTestId('tool-edit').click();
  await click(app, { x: 170, y: 82 });
  await expect(app.getByTestId('context-bar').getByRole('button', { name: 'Delete' })).toBeVisible();
  await expect(named(app, 'Full name')).not.toBeFocused();
  // Beside it is the field.
  const point = await onPage(app, { x: 170, y: 75 });
  const box = (await overlayOf(app).boundingBox())!;
  await app.mouse.click(box.x + point.x, box.y + point.y);
  await expect(named(app, 'Full name')).toBeFocused();
  await expect(app.getByTestId('context-bar')).toContainText('Full name');
});

/** An order with a total on its second page, and a day. */
async function order(): Promise<Uint8Array> {
  const money = script('AFNumber_Format(2, 0, 0, 0, "$", true);');
  const doc = await makeForm(({ widget }) => {
    const text = (T: string, TU: string, y: number, more: object = {}): object => ({ T: string(T), TU: string(TU), FT: 'Tx', Rect: [72, y, 232, y + 20], MK: { BC: [0.5] }, ...more });
    return [
      [widget({ ...text('count', 'Quantity', 700) }), widget({ ...text('price', 'Unit price', 660, { AA: { F: money } }) }), widget({ ...text('day', 'Order date', 620, { AA: { F: script('AFDate_FormatEx("mm/dd/yyyy");') } }) })],
      [widget({ ...text('total', 'Total', 700, { Ff: FLAG.readOnly, AA: { F: money, C: script('AFSimple_Calculate("PRD", new Array ("count", "price"));') } }) })],
    ];
  });
  return ordered(doc, 'total').save();
}

test('totals follow the answers and are shown the way the form wants', async ({ app, errors }) => {
  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('order.pdf', await order())]);
  await named(app, 'Quantity').click();
  await app.keyboard.type('2');
  await app.keyboard.press('Tab');
  await app.keyboard.type('1,234.5');
  // Nothing changes under the hands of someone who is typing.
  await expect(named(app, 'Unit price')).toHaveValue('1,234.5');
  const total = named(app, 'Total');
  await expect(total).toHaveValue('$2,469.00');
  await app.keyboard.press('Tab');
  await expect(named(app, 'Unit price')).toHaveValue('$1,234.50');

  await app.keyboard.type('someday');
  await expect(app.getByText(/^The form expects a date like \d\d\/\d\d\/\d{4}$/)).toBeVisible();
  await app.getByRole('button', { name: 'Today' }).click();
  const today = new Date();
  const day = [today.getMonth() + 1, today.getDate(), today.getFullYear()].map((part) => String(part).padStart(2, '0')).join('/');
  await expect(named(app, 'Order date')).toHaveValue(day);
  await expect(app.getByText(/^The form expects/)).toBeHidden();

  // A total can be read and copied, but not changed.
  await total.click();
  await expect(app.getByText('Worked out from other answers')).toBeVisible();
  await app.keyboard.type('1');
  await expect(total).toHaveValue('$2,469.00');

  // The total goes back together with the amount.
  await named(app, 'Unit price').click();
  await app.keyboard.press('ControlOrMeta+a');
  await app.keyboard.type('10');
  await expect(total).toHaveValue('$20.00');
  await app.keyboard.press('ControlOrMeta+z');
  await expect(total).toHaveValue('$2,469.00');

  const bytes = await save(app);
  expect(await answersOf(bytes)).toEqual({ count: ['2'], price: ['1234.5'], day: [day], total: ['2469'] });
  expect(await inkIn(bytes, 2, [74, 74, 200, 90])).toBeGreaterThan(150);
  expectNoErrors(errors);
});

test('letters that cannot be drawn are kept and explained', async ({ app }) => {
  await openForm(app);
  await named(app, 'Full name').click();
  await app.keyboard.insertText('山田 Ann');
  await expect(app.getByTestId('context-bar')).toContainText('山');
  const bytes = await save(app);
  expect((await answersOf(bytes)).name).toEqual(['山田 Ann']);
});

test('merged forms can be filled in one by one', async ({ app, errors }) => {
  const form = await registration();
  await openTool(app, 'merge');
  await addFiles(app, [pdfFile('ann.pdf', form), pdfFile('bob.pdf', form)]);
  await runPrimary(app);
  const merged = (await downloadResult(app)).bytes;

  await openTool(app, 'edit');
  await addFiles(app, [pdfFile('merged.pdf', merged)]);
  await named(app, 'Full name').click();
  await app.keyboard.type('Ann');
  // The second form starts on page 5.
  await app.getByRole('button', { name: 'Page 5', exact: true }).click();
  const second = app.locator('[data-page="4"]').getByRole('textbox', { name: 'Full name' });
  await expect(second).toHaveValue('');
  await second.click();
  await app.keyboard.type('Bob');
  await app.locator('[data-page="4"]').getByRole('radio', { name: 'Size: L' }).click();

  const answers = await answersOf(await save(app));
  expect(answers).toMatchObject({ name: ['Ann'], size: [], number: ['4711'], name_2: ['Bob'], size_2: ['L'], number_2: ['4711'] });
  expectNoErrors(errors);
});
