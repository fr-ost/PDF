/** A small writer for encrypted PDFs as Acrobat, iText, Word, ReportLab or macOS make them (RC4 128-bit or AES-128). */
import { createCipheriv, createHash } from 'node:crypto';

export const latin1 = (s: string) => Buffer.from(s, 'latin1');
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

export interface Cipher {
  /** An encrypted literal string. */
  str: (value: string | Uint8Array) => string;
  /** Encrypted stream data (`iv` only matters for AES). */
  data: (value: Uint8Array, iv?: number) => Buffer;
}

export function encryptedPdf(objects: Record<number, string | ((c: Cipher) => string | Buffer)>, options: { user?: string; aes?: boolean; id?: boolean; trailer?: string; short?: boolean } = {}): Uint8Array {
  const { user = '', aes = false, id: withId = true, short = false } = options;
  // Files of Acrobat's that use crypt filters with a key of 40 bits fill it up with zeros.
  const size = short ? 5 : 16;
  const filtered = aes || short;
  const id = withId ? md5(latin1('id')) : Buffer.alloc(0);
  const chain = (key: Buffer, first: Buffer) => Array.from({ length: 19 }, (_, i) => i + 1).reduce((v, i) => rc4(key.map((x) => x ^ i), v), rc4(key, first));
  const repeat = (value: Buffer) => Array.from({ length: 50 }).reduce<Buffer>((v) => md5(v.subarray(0, size)), value).subarray(0, size);
  const O = chain(repeat(md5(pad('owner'))), pad(user));
  const P = Buffer.from([0xfc, 0xff, 0xff, 0xff]); // -4: everything allowed
  const key = repeat(md5(pad(user), O, P, id));
  const U = Buffer.concat([chain(key, md5(PAD, id)), Buffer.alloc(16)]);
  const cipher = (n: number): Cipher => {
    const objectKey = md5(key, Buffer.alloc(16 - size), Buffer.from([n & 255, (n >> 8) & 255, 0, 0, 0]), aes ? latin1('sAlT') : Buffer.alloc(0));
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
  const filters = filtered ? `/CF << /StdCF << /CFM /${aes ? 'AESV2' : 'V2'} /AuthEvent /DocOpen /Length ${size} >> >> /StmF /StdCF /StrF /StdCF` : '';
  chunks.push(latin1(`${encrypt} 0 obj\n<< /Filter /Standard /V ${filtered ? 4 : 2} /R ${filtered ? 4 : 3} /Length ${8 * size} /P -4 /O <${O.toString('hex')}> /U <${U.toString('hex')}> ${filters} >>\nendobj\n`));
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
/** The objects of a page that says "Visible text". */
export const base = {
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  3: PAGE,
  4: contents,
  5: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
};
