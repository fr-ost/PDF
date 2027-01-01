import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addFiles, downloadResult, expect, openTool, pdfFile, runPrimary, test, waitForPages } from './fixtures';
import { makePng, makeSignedFieldPdf, makeTextPdf } from '../helpers/fixtures';
import { TOOLS } from '../../src/features/registry';

async function dropFiles(page: import('@playwright/test').Page, selector: string, files: { name: string; type: string; bytes: number[] }[]) {
  const dataTransfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([new Uint8Array(f.bytes)], f.name, { type: f.type }));
    return dt;
  }, files);
  await page.dispatchEvent(selector, 'dragenter', { dataTransfer });
  await page.dispatchEvent(selector, 'dragover', { dataTransfer });
  await page.dispatchEvent(selector, 'drop', { dataTransfer });
}

test.describe('file handling and errors', () => {
  test('rejects files that are not PDFs, even with a .pdf name', async ({ app }) => {
    await openTool(app, 'merge');
    await addFiles(app, [{ name: 'fake.pdf', mimeType: 'application/pdf', buffer: Buffer.from('<html><script>alert(1)</script></html>') }]);
    await expect(app.getByText('“fake.pdf” was not added')).toBeVisible();
    await expect(app.getByText('This doesn’t look like a PDF file.')).toBeVisible();
    await expect(app.getByTestId('file-tile')).toHaveCount(0);
  });

  test('rejects empty files', async ({ app }) => {
    await openTool(app, 'split');
    await addFiles(app, [{ name: 'empty.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(0) }]);
    await expect(app.getByText('The file is empty.')).toBeVisible();
  });

  test('shows a clear error for a damaged PDF', async ({ app }) => {
    const good = await makeTextPdf({ pages: 2 });
    const broken = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(good.slice(400, 900))]);
    await openTool(app, 'merge');
    await addFiles(app, [pdfFile('broken.pdf', broken), pdfFile('good.pdf', good)]);
    await expect(app.getByTestId('file-tile')).toHaveCount(2);
    await expect(app.getByTestId('file-tile').first()).toContainText(/damaged|could not|invalid/i);
    await expect(app.getByTestId('primary-action')).toBeDisabled();
    await app.getByRole('button', { name: 'Remove broken.pdf' }).click();
    await expect(app.getByTestId('file-tile')).toHaveCount(1);
  });

  test('a damaged PDF is explained in every tool that takes one file', async ({ app }) => {
    const good = await makeTextPdf({ pages: 2 });
    const broken = pdfFile('broken.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(good.slice(400, 900))]));
    for (const tool of TOOLS.filter((t) => t.accepts === 'pdf' && !t.multiple)) {
      await openTool(app, tool.id);
      await addFiles(app, [broken]);
      const alert = app.getByRole('alert').filter({ hasText: 'This file can’t be opened' });
      await expect(alert, tool.id).toContainText('“broken.pdf” appears to be damaged or incomplete.');
      await expect(app.getByTestId('primary-action')).toHaveCount(0);
      await alert.getByRole('button', { name: 'Choose another file' }).click();
      await expect(app.getByTestId('dropzone')).toBeVisible();
    }
  });

  test('Organize explains a damaged PDF and works on with the others', async ({ app }) => {
    const good = await makeTextPdf({ pages: 2 });
    await openTool(app, 'organize');
    await addFiles(app, [pdfFile('broken.pdf', Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(good.slice(400, 900))])), pdfFile('good.pdf', good)]);
    await waitForPages(app, 2);
    const alert = app.getByRole('alert').filter({ hasText: '“broken.pdf” appears to be damaged or incomplete.' });
    await expect(alert).toBeVisible();
    await expect(app.getByTestId('primary-action')).toBeEnabled();
    await alert.getByRole('button', { name: 'Remove' }).click();
    await expect(alert).toHaveCount(0);
    await waitForPages(app, 2);
  });

  test('a file that was changed or deleted after it was added is named, and can be chosen again', async ({ app }) => {
    const dir = mkdtempSync(join(tmpdir(), 'unique-pdf-changed-'));
    try {
      const path = join(dir, 'report.pdf');
      const add = async () => {
        writeFileSync(path, await makeTextPdf({ pages: 2 }));
        await app.setInputFiles('[data-testid=file-input]', path);
        await waitForPages(app, 2);
      };
      const message = app.getByTestId('error-message');
      await openTool(app, 'rotate');
      for (const change of [() => appendFileSync(path, '\n% saved again\n'), () => rmSync(path)]) {
        await add();
        await app.getByRole('button', { name: 'Rotate 180°' }).click();
        change();
        await runPrimary(app);
        await expect(message).toHaveText('“report.pdf” was probably changed, moved or deleted after you added it.');
        await expect(app.getByRole('button', { name: 'Retry' })).toHaveCount(0);
        await app.getByRole('button', { name: 'Choose the file again' }).click();
        await expect(app.getByTestId('dropzone')).toBeVisible();
      }
      await add();
      await app.getByRole('button', { name: 'Rotate 180°' }).click();
      await runPrimary(app);
      await downloadResult(app);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('accepts files dropped on the drop zone', async ({ app }) => {
    await openTool(app, 'split');
    await dropFiles(app, '[data-testid=dropzone]', [{ name: 'dropped.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 3 })) }]);
    await waitForPages(app, 3);
  });

  test('dropping a PDF on a tool card opens that tool with the file', async ({ app }) => {
    await dropFiles(app, '[data-testid=tool-card-rotate]', [{ name: 'card.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 2 })) }]);
    await expect(app.locator('h1')).toHaveText('Rotate PDF');
    await waitForPages(app, 2);
  });

  test('dropping images on the home screen opens Images to PDF', async ({ app }) => {
    const png = await app.evaluate(async () => {
      const c = new OffscreenCanvas(20, 20);
      c.getContext('2d')!.fillRect(0, 0, 20, 20);
      return Array.from(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    });
    await dropFiles(app, '[data-testid=dropzone]', [{ name: 'a.png', type: 'image/png', bytes: png }]);
    await expect(app.locator('h1')).toHaveText('Images to PDF');
    await expect(app.getByTestId('file-tile')).toHaveCount(1);
  });

  test('dropping one PDF on the home screen suggests tools', async ({ app }) => {
    await dropFiles(app, '[data-testid=dropzone]', [{ name: 'q.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 1 })) }]);
    await expect(app.getByText('What would you like to do with “q.pdf”?')).toBeVisible();
    await app.getByTestId('choose-compress').click();
    await expect(app.locator('h1')).toHaveText('Compress PDF');
  });

  test('a tool for one file takes the first PDF that was dropped and names the other files', async ({ app }) => {
    await openTool(app, 'split');
    await dropFiles(app, '[data-testid=dropzone]', [
      { name: 'photo.png', type: 'image/png', bytes: Array.from(makePng(20, 20, (ctx) => ctx.fillRect(0, 0, 9, 9))) },
      { name: 'first.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 3 })) },
      { name: 'second.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 1 })) },
    ]);
    await waitForPages(app, 3);
    const notice = app.getByRole('status').filter({ hasText: '2 files were not added' });
    await expect(notice).toContainText('photo.png: This tool needs a PDF file.');
    await expect(notice).toContainText('second.pdf: This tool takes one file at a time.');
  });

  test('the home screen names the files it leaves out', async ({ app }) => {
    const photo = { name: 'photo.png', type: 'image/png', bytes: Array.from(makePng(20, 20, (ctx) => ctx.fillRect(0, 0, 9, 9))) };
    const notes = { name: 'notes.txt', type: 'text/plain', bytes: [104, 105] };
    await dropFiles(app, '[data-testid=dropzone]', [photo, { name: 'report.pdf', type: 'application/pdf', bytes: Array.from(await makeTextPdf({ pages: 1 })) }, notes]);
    const chooser = app.getByRole('dialog');
    await expect(chooser).toContainText('What would you like to do with “report.pdf”?');
    await expect(chooser).toContainText('“photo.png” and “notes.txt” are not PDFs and are left out.');
    await app.keyboard.press('Escape');
    // Without a PDF among them, the images go straight to their tool.
    await dropFiles(app, '[data-testid=dropzone]', [photo, notes]);
    await expect(app.locator('h1')).toHaveText('Images to PDF');
    await expect(app.getByTestId('file-tile')).toHaveCount(1);
    await expect(app.getByText('“notes.txt” was not added')).toBeVisible();
  });

  test('only files light up a drop zone, not dragged text', async ({ app }) => {
    const drag = (target: string, text: boolean) =>
      app.evaluate(
        ({ target, text }) => {
          const dt = new DataTransfer();
          if (text) dt.setData('text/plain', 'some selected words');
          else dt.items.add(new File(['x'], 'a.pdf'));
          const el = document.querySelector(target)!;
          el.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
          const over = new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true });
          el.dispatchEvent(over);
          return over.defaultPrevented;
        },
        { target, text },
      );
    expect(await drag('[data-testid=dropzone]', true)).toBe(false);
    await expect(app.getByText('Drop PDFs or images here')).toBeVisible();
    expect(await drag('[data-testid=tool-card-rotate]', true)).toBe(false);
    await expect(app.getByTestId('tool-card-rotate')).not.toContainText('Drop to open');
    expect(await drag('[data-testid=dropzone]', false)).toBe(true);
    await expect(app.getByText('Release to add files')).toBeVisible();
    expect(await drag('[data-testid=tool-card-rotate]', false)).toBe(true);
    await expect(app.getByTestId('tool-card-rotate')).toContainText('Drop to open with these files');
  });
});

test('warns before modifying a digitally signed PDF', async ({ app }) => {
  await openTool(app, 'rotate');
  await addFiles(app, [pdfFile('signed.pdf', await makeSignedFieldPdf())]);
  await expect(app.getByTestId('signed-warning')).toContainText('This PDF is digitally signed');
});

test('says which of several PDFs are digitally signed', async ({ app }) => {
  const warning = app.getByTestId('signed-warning');
  await openTool(app, 'merge');
  await addFiles(app, [pdfFile('plain.pdf', await makeTextPdf({ pages: 1 })), pdfFile('contract.pdf', await makeSignedFieldPdf())]);
  await expect(warning).toContainText('“contract.pdf” is digitally signed');
  await addFiles(app, [pdfFile('offer.pdf', await makeSignedFieldPdf())]);
  await expect(warning).toContainText('2 of these PDFs are digitally signed');
});

for (const [what, bytes] of [
  ['ordinary PDFs', () => makeTextPdf({ pages: 1 })],
  ['a form that nobody has signed yet', () => makeSignedFieldPdf({ signed: false })],
] as const) {
  test(`does not warn for ${what}`, async ({ app }) => {
    await openTool(app, 'rotate');
    await addFiles(app, [pdfFile('plain.pdf', await bytes())]);
    await expect(app.getByTestId('page-card')).toHaveCount(1);
    await expect(app.getByTestId('signed-warning')).toHaveCount(0);
  });
}

for (const tool of ['pdf-to-images', 'ai-chat', 'ai-summary']) {
  test(`does not warn in ${tool}, which never saves a PDF`, async ({ app }) => {
    await openTool(app, tool);
    await addFiles(app, [pdfFile('signed.pdf', await makeSignedFieldPdf())]);
    // The file has been read, so its signature is known.
    await expect(tool === 'pdf-to-images' ? app.getByTestId('page-card') : app.getByText(/1 page · \d+ words?/)).toBeVisible();
    await expect(app.getByTestId('signed-warning')).toHaveCount(0);
  });
}
