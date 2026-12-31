/**
 * Reads classic Type 1 font programs, as written by TeX and older design
 * software: the built-in encoding and the names of the glyphs they contain.
 */
import { STANDARD_ENCODING } from './data/encodings';

const latin1 = new TextDecoder('latin1');

export class Type1Font {
  private constructor(
    private readonly glyphs: ReadonlySet<string>,
    /** Built-in encoding: code to glyph name. */
    readonly encoding: readonly (string | undefined)[],
  ) {}

  has(name: string): boolean {
    return this.glyphs.has(name);
  }

  static parse(data: Uint8Array): Type1Font | undefined {
    const program = data[0] === 0x80 ? joinSegments(data) : data;
    const head = latin1.decode(program.subarray(0, Math.min(program.length, 200_000)));
    const marker = head.indexOf('eexec');
    if (marker < 0) return undefined;
    const glyphs = readGlyphNames(decryptProgram(program, marker + 5));
    return glyphs.size > 0 ? new Type1Font(glyphs, readEncoding(head.slice(0, marker))) : undefined;
  }
}

/** PFB files store the program in segments, each with a six byte header. */
function joinSegments(data: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let p = 0; data[p] === 0x80 && (data[p + 1] === 1 || data[p + 1] === 2); ) {
    const length = data[p + 2]! | (data[p + 3]! << 8) | (data[p + 4]! << 16) | (data[p + 5]! << 24);
    parts.push(data.subarray(p + 6, p + 6 + length));
    p += 6 + Math.max(0, length);
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const isHexDigit = (c: number): boolean => (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

function decryptProgram(data: Uint8Array, start: number): Uint8Array {
  while (data[start] === 0x20 || data[start] === 0x09 || data[start] === 0x0a || data[start] === 0x0d) start++;
  let cipher = data.subarray(start);
  if (cipher.length >= 8 && cipher.subarray(0, 8).every((c) => isHexDigit(c) || c === 0x0a || c === 0x0d)) {
    const digits = Array.from(cipher).filter(isHexDigit);
    cipher = new Uint8Array(digits.length >> 1).map((_, i) => Number.parseInt(String.fromCharCode(digits[i * 2]!, digits[i * 2 + 1]!), 16));
  }
  const plain = new Uint8Array(cipher.length);
  let key = 55665;
  for (let i = 0; i < cipher.length; i++) {
    const c = cipher[i]!;
    plain[i] = c ^ (key >> 8);
    key = ((c + key) * 52845 + 22719) & 0xffff;
  }
  return plain.subarray(4);
}

/** Walks "/name length RD <data> ND" entries; the data is binary, so it is skipped by length. */
function readGlyphNames(program: Uint8Array): Set<string> {
  const text = latin1.decode(program);
  const names = new Set<string>();
  const start = text.indexOf('/CharStrings');
  if (start < 0) return names;
  const entry = /\/([^\s/]+)\s+(\d+)\s+(?:RD|-\||\S{1,12}) /y;
  let p = start + '/CharStrings'.length;
  while (p < text.length) {
    const slash = text.indexOf('/', p);
    if (slash < 0) break;
    if (names.size > 0 && /\bend\b/.test(text.slice(p, slash))) break;
    entry.lastIndex = slash;
    const match = entry.exec(text);
    if (!match) {
      p = slash + 1;
      continue;
    }
    names.add(match[1]!);
    p = entry.lastIndex + Number(match[2]);
  }
  return names;
}

function readEncoding(head: string): (string | undefined)[] {
  const start = head.indexOf('/Encoding');
  if (start < 0 || /^\/Encoding\s+StandardEncoding/.test(head.slice(start, start + 60))) return [...STANDARD_ENCODING];
  const encoding = new Array<string | undefined>(256).fill(undefined);
  for (const [, radix, digits, name] of head.slice(start).matchAll(/dup\s+(?:(\d+)#)?([0-9a-zA-Z]+)\s*\/(\S+)\s+put/g)) {
    const code = Number.parseInt(digits!, radix ? Number(radix) : 10);
    if (code >= 0 && code < 256 && name !== '.notdef') encoding[code] = name;
  }
  return encoding;
}
