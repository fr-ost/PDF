import { createCipheriv, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, protectPdf, unlockPdf } from '../../src/pdf/engines/security';
import { passwordAttempts, passwordProblem } from '../../src/pdf/passwords';
import { base, encryptedPdf } from '../helpers/encrypted';
import { makeTextPdf, source } from '../helpers/fixtures';
import { extractText, openWithPdfjs } from '../helpers/pdfjs';

const sha256 = (...parts: Uint8Array[]) => parts.reduce((h, p) => h.update(p), createHash('sha256')).digest();
const cbc = (key: Uint8Array, iv: Uint8Array, data: Uint8Array, padding: boolean) => {
  const c = createCipheriv('aes-256-cbc', key, iv).setAutoPadding(padding);
  return Buffer.concat([c.update(data), c.final()]);
};

/** A PDF protected the way Acrobat 9 does it (AES-256, revision 5). The password is stored as UTF-8. */
function acrobat9(password: string): Uint8Array {
  const pw = Buffer.from(password, 'utf8');
  const zero = Buffer.alloc(16);
  const fileKey = sha256(Buffer.from('file key'));
  const salts = (n: number) => [Buffer.alloc(8, n), Buffer.alloc(8, n + 1)] as const;
  const [uv, uk] = salts(1);
  const U = Buffer.concat([sha256(pw, uv), uv, uk]);
  const UE = cbc(sha256(pw, uk), zero, fileKey, false);
  const owner = Buffer.from('owner');
  const [ov, ok] = salts(3);
  const O = Buffer.concat([sha256(owner, ov, U), ov, ok]);
  const OE = cbc(sha256(owner, ok, U), zero, fileKey, false);
  const perms = createCipheriv('aes-256-ecb', fileKey, null).setAutoPadding(false);
  const Perms = Buffer.concat([perms.update(Buffer.from('fcffffffffffffff5461646200000000', 'hex')), perms.final()]);
  const iv = Buffer.alloc(16, 7);
  const data = Buffer.concat([iv, cbc(fileKey, iv, Buffer.from('BT /F1 14 Tf 20 160 Td (Secret page) Tj ET'), true)]);
  const objects: (string | Buffer)[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    Buffer.concat([Buffer.from(`<< /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Filter /Standard /V 5 /R 5 /Length 256 /P -4 /U <${U.toString('hex')}> /UE <${UE.toString('hex')}> /O <${O.toString('hex')}> /OE <${OE.toString('hex')}> /Perms <${Perms.toString('hex')}> /CF << /StdCF << /CFM /AESV3 /AuthEvent /DocOpen /Length 32 >> >> /StmF /StdCF /StrF /StdCF >>`,
  ];
  const chunks: Buffer[] = [Buffer.from('%PDF-1.7\n')];
  const offsets = objects.map((body, i) => {
    const at = Buffer.concat(chunks).length;
    chunks.push(Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(body as string), Buffer.from('\nendobj\n'));
    return at;
  });
  const start = Buffer.concat(chunks).length;
  chunks.push(Buffer.from(`xref\n0 7\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 7 /Root 1 0 R /Encrypt 6 0 R /ID [<00> <00>] >>\nstartxref\n${start}\n%%EOF\n`));
  return new Uint8Array(Buffer.concat(chunks));
}

/** Files up to AES-128 hold passwords in a character set of their own. */
describe('Passwords of older files', () => {
  const PASSWORDS = [['hasło', 'has\x9bo'], ['€uro…', '\xa0uro\x83'], ['Grüße', 'Gr\xfc\xdfe'], ['plain ascii', 'plain ascii']] as const;
  for (const [password, user] of PASSWORDS) {
    it.each([['RC4', false], ['AES-128', true]])(`“${password}” opens files (%s)`, async (_, aes) => {
      const locked = encryptedPdf(base, { user, aes });
      expect(await extractText(await unlockPdf(source(locked, 'in.pdf', password)))).toEqual(['Visible text']);
      // The pages are shown by PDF.js, which does not know that character set.
      const opened = await Promise.allSettled(passwordAttempts(password).map((attempt) => openWithPdfjs(locked, attempt)));
      expect(opened.some(({ status }) => status === 'fulfilled')).toBe(true);
    });
  }

  it('are tried in another form only if there is one', () => {
    expect(['secret', 'Grüße', 'Пароль', 'hasło', ''].map(passwordAttempts)).toEqual([['secret'], ['Grüße'], ['Пароль'], ['hasło', 'has\x9bo'], ['']]);
  });
});

describe('Characters that apps read in different ways', () => {
  const ODD = ['m²', '5 µm', 'x\u00a0y', 'soft\u00adhyphen', 'e\u0301te\u0301'];

  it.each(ODD)('open files that were protected with what they stand for (“%s”)', async (password) => {
    const meaning = password.replace('\u00a0', ' ').replace('\u00ad', '').normalize('NFKC');
    const locked = await protectPdf(source(await makeTextPdf({ pages: 1 })), { userPassword: meaning, permissions: ALL_PERMISSIONS });
    await expect(unlockPdf(source(locked, 'in.pdf', password))).resolves.toBeInstanceOf(Uint8Array);
  });

  it('are not accepted for new passwords', async () => {
    for (const password of ODD) {
      expect(passwordProblem(password)).toMatch(/PDF apps/);
      await expect(protectPdf(source(await makeTextPdf({ pages: 1 })), { userPassword: password, permissions: ALL_PERMISSIONS })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(protectPdf(source(await makeTextPdf({ pages: 1 })), { userPassword: 'good', ownerPassword: password, permissions: ALL_PERMISSIONS })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    expect(passwordProblem('m²')).toContain('“²”');
    expect(['secret', 'Grüße', 'hasło', 'Пароль', '密码', 'two words', '€uro!'].map(passwordProblem)).toEqual(Array(7).fill(undefined));
    expect(passwordProblem('é'.repeat(64))).toMatch(/too long|at most/);
  });
});

describe('Unlock accepts the right password for files protected with Acrobat 9', () => {
  for (const password of ['plain ascii', 'Grüße', '€uro', 'Пароль', '密码']) {
    it(`“${password}”`, async () => {
      const locked = acrobat9(password);
      await expect(openWithPdfjs(locked, password).then((d) => d.numPages)).resolves.toBe(1);
      const unlocked = await unlockPdf(source(locked, 'in.pdf', password));
      expect(await extractText(unlocked)).toEqual(['Secret page']);
    });
  }
});
