import { createCipheriv, createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { assembleInPlace } from '../../src/pdf/engines/assemble';
import { inspectEncryption } from '../../src/pdf/engines/load';
import { readMetadata } from '../../src/pdf/engines/metadata';
import { ALL_PERMISSIONS, protectPdf, unlockPdf } from '../../src/pdf/engines/security';
import { source } from '../helpers/fixtures';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';

/* A small writer for encrypted PDFs as Acrobat, iText, Word, ReportLab or macOS make them (RC4 128-bit or AES-128). */
const latin1 = (s: string) => Buffer.from(s, 'latin1');
const md5 = (...parts: Buffer[]) => parts.reduce((h, p) => h.update(p), createHash('md5')).digest();
const PAD = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
const pad = (password: string) => Buffer.concat([latin1(password), PAD]).subarray(0, 32);

function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i]! + key[i % key.length]!) & 255;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  let a = 0;
  let b = 0;
  return Buffer.from(data.map((byte) => {
    a = (a + 1) & 255;
    b = (b + s[a]!) & 255;
    [s[a], s[b]] = [s[b]!, s[a]!];
    return byte ^ s[(s[a]! + s[b]!) & 255]!;
  }));
}

/** Writes bytes as a literal string: only brackets, backslashes and line breaks are escaped. */
const literal = (bytes: Uint8Array) =>
  `(${Array.from(bytes, (c) => (c === 0x28 || c === 0x29 || c === 0x5c ? `\\${String.fromCharCode(c)}` : c === 0x0d ? '\\r' : c === 0x0a ? '\\n' : String.fromCharCode(c))).join('')})`;

interface Cipher {
  /** An encrypted literal string. */
  str: (value: string | Uint8Array) => string;
  /** Encrypted stream data (`iv` only matters for AES). */
  data: (value: Uint8Array, iv?: number) => Buffer;
}

function encryptedPdf(objects: Record<number, string | ((c: Cipher) => string | Buffer)>, options: { user?: string; aes?: boolean; id?: boolean; trailer?: string } = {}): Uint8Array {
  const { user = '', aes = false, id: withId = true } = options;
  const id = withId ? md5(latin1('id')) : Buffer.alloc(0);
  const chain = (key: Buffer, first: Buffer) => Array.from({ length: 19 }, (_, i) => i + 1).reduce((v, i) => rc4(key.map((x) => x ^ i), v), rc4(key, first));
  const repeat = (value: Buffer) => Array.from({ length: 50 }).reduce<Buffer>((v) => md5(v), value);
  const O = chain(repeat(md5(pad('owner'))), pad(user));
  const P = Buffer.from([0xfc, 0xff, 0xff, 0xff]); // -4: everything allowed
  const key = repeat(md5(pad(user), O, P, id));
  const U = Buffer.concat([chain(key, md5(PAD, id)), Buffer.alloc(16)]);
  const cipher = (n: number): Cipher => {
    const objectKey = md5(key, Buffer.from([n & 255, (n >> 8) & 255, 0, 0, 0]), aes ? latin1('sAlT') : Buffer.alloc(0));
    const data = (value: Uint8Array, iv = 0) => {
      if (!aes) return rc4(objectKey, value);
      const start = md5(Buffer.from([iv & 255, iv >> 8]));
      const c = createCipheriv('aes-128-cbc', objectKey, start);
      return Buffer.concat([start, c.update(value), c.final()]);
    };
    return { data, str: (value) => literal(data(typeof value === 'string' ? latin1(value) : value)) };
  };
  const numbers = Object.keys(objects).map(Number);
  const encrypt = Math.max(...numbers) + 1;
  const chunks: Buffer[] = [latin1('%PDF-1.6\n%\xE2\xE3\xCF\xD3\n')];
  for (const n of numbers) {
    const body = objects[n]!;
    const value = typeof body === 'function' ? body(cipher(n)) : body;
    chunks.push(latin1(`${n} 0 obj\n`), typeof value === 'string' ? latin1(value) : value, latin1('\nendobj\n'));
  }
  const filters = aes ? '/CF << /StdCF << /CFM /AESV2 /AuthEvent /DocOpen /Length 16 >> >> /StmF /StdCF /StrF /StdCF' : '';
  chunks.push(latin1(`${encrypt} 0 obj\n<< /Filter /Standard /V ${aes ? 4 : 2} /R ${aes ? 4 : 3} /Length 128 /P -4 /O <${O.toString('hex')}> /U <${U.toString('hex')}> ${filters} >>\nendobj\n`));
  const ids = withId ? `/ID [<${id.toString('hex')}> <${id.toString('hex')}>]` : '';
  chunks.push(latin1(`trailer\n<< /Size ${encrypt + 1} /Root 1 0 R /Encrypt ${encrypt} 0 R ${ids} ${options.trailer ?? ''} >>\nstartxref\n0\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}

const CONTENT = 'BT /F1 14 Tf 20 160 Td (Visible text) Tj ET';
const contents = (c: Cipher) => {
  const data = c.data(latin1(CONTENT));
  return Buffer.concat([latin1(`<< /Length ${data.length} >>\nstream\n`), data, latin1('\nendstream')]);
};
const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im 6 0 R >> >> >>';
const base = {
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: PAGE,
  4: contents,
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
};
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
