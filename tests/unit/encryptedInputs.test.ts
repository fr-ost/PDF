import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { assembleInPlace } from '../helpers/assemble';
import { inspectEncryption } from '../../src/pdf/engines/load';
import { readMetadata } from '../../src/pdf/engines/metadata';
import { ALL_PERMISSIONS, protectPdf, unlockPdf } from '../../src/pdf/engines/security';
import { base, encryptedPdf, latin1, type Cipher } from '../helpers/encrypted';
import { source } from '../helpers/fixtures';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';

const rotate = (bytes: Uint8Array, password?: string) => assembleInPlace([source(bytes, 'in.pdf', password)], [{ source: 0, page: 0, rotate: 90 }]);
const info = async (bytes: Uint8Array) => (await (await openWithPdfjs(bytes)).getMetadata()).info as Record<string, unknown>;
const utf16 = (s: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(s, 'utf16le').swap16()]);

describe('encrypted files from other apps', () => {
  for (const aes of [false, true]) {
    it(`keeps text that contains brackets, backslashes or Cyrillic letters (${aes ? 'AES-128' : 'RC4'})`, async () => {
      const titles = ['Smile :) and (open', 'C:\\new\\report', utf16('Щука и Ящик')];
      const expected = ['Smile :) and (open', 'C:\\new\\report', 'Щука и Ящик'];
      for (const [i, title] of titles.entries()) {
        const input = encryptedPdf({ ...base, 6: (c) => `<< /Title ${c.str(title)} >>` }, { user: 'secret', aes, trailer: '/Info 6 0 R' });
        expect((await info(await unlockPdf(source(input, 'in.pdf', 'secret')))).Title).toBe(expected[i]);
        expect((await info(await rotate(input, 'secret'))).Title).toBe(expected[i]);
      }
    });
  }

  it('keeps images whose colour table is a string', async () => {
    // One pixel, palette entry 0 = (40, 41, 92): the bytes of "(", ")" and "\".
    const image = (c: Cipher) => {
      const data = c.data(Buffer.from([0]));
      return Buffer.concat([latin1(`<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 1 ${c.str(Buffer.from([40, 41, 92, 255, 0, 0]))}] /Length ${data.length} >>\nstream\n`), data, latin1('\nendstream')]);
    };
    const draw = (c: Cipher) => {
      const data = c.data(latin1('q 300 0 0 200 0 0 cm /Im Do Q'));
      return Buffer.concat([latin1(`<< /Length ${data.length} >>\nstream\n`), data, latin1('\nendstream')]);
    };
    const input = encryptedPdf({ ...base, 4: draw, 6: image });
    expect((await renderPage(input)).pixel(150, 100)).toEqual([40, 41, 92]);
    expect((await renderPage(await rotate(input))).pixel(100, 150)).toEqual([40, 41, 92]);
  });

  it('keeps the end of a page whose encrypted data ends in a line-break byte', async () => {
    // macOS and others write the length after the stream ("/Length 7 0 R"). One AES stream in 256 ends in 0x0D.
    const text = deflateSync(latin1('BT /F1 12 Tf 20 170 Td 16 TL (Invoice 2041) Tj T* (Item one 100.00) Tj T* (Item two 250.00) Tj T* (Total due 350.00) Tj ET'));
    let length = 0;
    const page = (c: Cipher) => {
      let data = c.data(text);
      for (let iv = 1; data[data.length - 1] !== 0x0d; iv++) data = c.data(text, iv);
      length = data.length;
      return Buffer.concat([latin1('<< /Length 7 0 R /Filter /FlateDecode >>\nstream\n'), data, latin1('\nendstream')]);
    };
    const input = encryptedPdf({ ...base, 4: page, 7: () => String(length) }, { aes: true });
    expect((await extractText(input))[0]).toContain('Total due 350.00');
    expect((await extractText(await rotate(input)))[0]).toContain('Total due 350.00');
  });

  it('opens files with a short key', async () => {
    const locked = encryptedPdf(base, { user: 'secret', short: true });
    expect((await extractText(locked, 'secret'))[0]).toBe('Visible text'); // viewers open it
    expect((await extractText(await unlockPdf(source(locked, 'in.pdf', 'secret'))))[0]).toBe('Visible text');
    expect((await extractText(await rotate(encryptedPdf(base, { short: true }))))[0]).toBe('Visible text');
  });

  it('opens files without a file identifier (/ID)', async () => {
    const locked = encryptedPdf(base, { user: 'secret', id: false });
    expect((await extractText(locked, 'secret'))[0]).toBe('Visible text'); // viewers open it
    expect((await extractText(await unlockPdf(source(locked, 'in.pdf', 'secret'))))[0]).toBe('Visible text');
    const ownerOnly = encryptedPdf(base, { id: false });
    expect(await inspectEncryption(ownerOnly, 'in.pdf')).toEqual({ encrypted: true, needsPassword: false });
    expect((await extractText(await rotate(ownerOnly)))[0]).toBe('Visible text');
  });
});

describe('files protected by Unique PDF itself', () => {
  it('get their title and author back after unlocking, and Edit metadata shows them', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 200]).drawText('Hello', { x: 20, y: 100, size: 14, font: await doc.embedFont(StandardFonts.Helvetica) });
    doc.setTitle('Yearly report');
    doc.setAuthor('A. Writer');
    const locked = await protectPdf(source(await doc.save()), { userPassword: 'pw', permissions: ALL_PERMISSIONS });
    expect((await readMetadata(source(locked, 'in.pdf', 'pw'))).title).toBe('Yearly report');
    expect(await info(await unlockPdf(source(locked, 'in.pdf', 'pw')))).toMatchObject({ Title: 'Yearly report', Author: 'A. Writer' });
  });
});
