/**
 * Passwords: what someone types, and what stands for it in a file. Files up to
 * AES-128 use PDF's own character set, which most apps take for Latin-1. With
 * AES-256 it is UTF-8, and some apps first replace characters that mean the
 * same as others ("m²" becomes "m2").
 */

/** The characters that PDF's own set has elsewhere than Latin-1, or that Latin-1 does not have at all. */
const MOVED = new Map<string, number>([
  ...Array.from('˘ˇˆ˙˝˛˚˜', (c, i): [string, number] => [c, 0x18 + i]),
  ...Array.from('•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž', (c, i): [string, number] => [c, 0x80 + i]),
  ['€', 0xa0],
]);

/** What to try, one after the other, to open a file with a password. */
export function passwordAttempts(password: string): string[] {
  const chars = [...password];
  const isMoved = chars.some((c) => MOVED.has(c)) && chars.every((c) => MOVED.has(c) || c <= '\u00ff');
  return isMoved ? [password, chars.map((c) => (MOVED.has(c) ? String.fromCharCode(MOVED.get(c)!) : c)).join('')] : [password];
}

/** The password after replacing characters that mean the same as others, the way PDF 2.0 asks for. */
export function preparedPassword(password: string): string {
  return password
    .replace(/[\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000]/g, ' ')
    .replace(/\u00ad|\u034f|\u1806|[\u180b-\u180d]|\u200c|\u200d|\u2060|[\ufe00-\ufe0f]|\ufeff/g, '')
    .normalize('NFKC');
}

/** AES-256 files have room for this much. */
const MAX_BYTES = 127;

/** What speaks against protecting a file with a password. */
export function passwordProblem(password: string): string | undefined {
  if (new TextEncoder().encode(password).length > MAX_BYTES) return `Passwords can be at most ${MAX_BYTES} bytes long.`;
  const odd = Array.from(new Intl.Segmenter().segment(password), ({ segment }) => segment).find((c) => preparedPassword(c) !== c);
  if (odd === undefined) return undefined;
  return /^[\s\p{Cf}]/u.test(odd)
    ? 'There is a special space or an invisible character that PDF apps read in different ways. Type the password instead of pasting it.'
    : `PDF apps read “${odd}” in different ways. Use another character.`;
}
