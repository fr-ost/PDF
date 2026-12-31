/**
 * Reads Compact Font Format programs ("Type1C", "CIDFontType0C" and the CFF
 * table of OpenType fonts): glyph names or CIDs, the built-in encoding, and
 * which glyphs have an outline.
 */
import { CFF_STANDARD_STRINGS, STANDARD_ENCODING } from './data/encodings';

interface Index {
  count: number;
  /** Start of item i; item i ends where item i + 1 starts. */
  at(i: number): number;
  end: number;
}

const OP = { charset: 15, encoding: 16, charStrings: 17, registryOrderingSupplement: 1230 } as const;

export class CffFont {
  private constructor(
    private readonly data: Uint8Array,
    private readonly charStrings: Index,
    readonly isCid: boolean,
    /** Per glyph: its name, or its CID in CID-keyed fonts. */
    private readonly names: readonly string[],
    private readonly cids: readonly number[],
    /** Built-in encoding: code to glyph name. */
    readonly encoding: readonly (string | undefined)[],
  ) {}

  private nameToGlyph: Map<string, number> | undefined;
  private cidToGlyph: Map<number, number> | undefined;

  static parse(data: Uint8Array): CffFont | undefined {
    try {
      return CffFont.read(data);
    } catch {
      return undefined;
    }
  }

  private static read(data: Uint8Array): CffFont | undefined {
    // Some files have junk before the header.
    let start = 0;
    while (start < data.length - 4 && data[start] !== 1 && start < 1024) start++;
    const bytes = start ? data.subarray(start) : data;
    if (bytes.length < 8 || bytes[0] !== 1) return undefined;
    const nameIndex = readIndex(bytes, bytes[2]!);
    const topIndex = readIndex(bytes, nameIndex.end);
    const strings = readIndex(bytes, topIndex.end);
    if (topIndex.count < 1) return undefined;
    const top = readDict(bytes, topIndex.at(0), topIndex.at(1));
    const charStringsAt = top.get(OP.charStrings)?.[0];
    if (!charStringsAt) return undefined;
    const charStrings = readIndex(bytes, charStringsAt);
    if (charStrings.count < 1) return undefined;
    const isCid = top.has(OP.registryOrderingSupplement);

    const text = (sid: number): string => {
      if (sid < CFF_STANDARD_STRINGS.length) return CFF_STANDARD_STRINGS[sid] ?? '.notdef';
      const i = sid - CFF_STANDARD_STRINGS.length;
      return i < strings.count ? String.fromCharCode(...bytes.subarray(strings.at(i), strings.at(i + 1))) : '';
    };
    const ids = readCharset(bytes, top.get(OP.charset)?.[0] ?? 0, charStrings.count, isCid);
    const names = isCid ? [] : ids.map(text);
    const encoding = isCid ? [] : readEncoding(bytes, top.get(OP.encoding)?.[0] ?? 0, names, text);
    return new CffFont(bytes, charStrings, isCid, names, isCid ? ids : [], encoding);
  }

  get glyphCount(): number {
    return this.charStrings.count;
  }

  /** Glyph number by name, 0 when the font has no such glyph. */
  glyphByName(name: string): number {
    if (!this.nameToGlyph) {
      this.nameToGlyph = new Map();
      this.names.forEach((n, i) => this.nameToGlyph!.has(n) || this.nameToGlyph!.set(n, i));
    }
    return this.nameToGlyph.get(name) ?? 0;
  }

  glyphName(glyph: number): string | undefined {
    return this.names[glyph];
  }

  /** Glyph number by CID. Fonts that are not CID-keyed use the CID as the glyph number. */
  glyphByCid(cid: number): number {
    if (!this.isCid) return cid < this.glyphCount ? cid : 0;
    if (!this.cidToGlyph) {
      this.cidToGlyph = new Map();
      this.cids.forEach((c, i) => this.cidToGlyph!.has(c) || this.cidToGlyph!.set(c, i));
    }
    return this.cidToGlyph.get(cid) ?? 0;
  }

  /** Whether a glyph draws anything: its program has a path operator or calls a subroutine. */
  hasOutline(glyph: number): boolean {
    if (glyph < 0 || glyph >= this.glyphCount) return false;
    const end = this.charStrings.at(glyph + 1);
    for (let p = this.charStrings.at(glyph); p < end; ) {
      const b = this.data[p]!;
      if (b >= 32) p += b < 247 ? 1 : b < 255 ? 2 : 5;
      else if (b === 28) p += 3;
      else if (b === 14) return false; // endchar before anything was drawn
      else if (b === 1 || b === 3 || b === 18 || b === 23) p++; // hints
      else return true;
    }
    return false;
  }
}

function readIndex(data: Uint8Array, p: number): Index {
  if (p + 2 > data.length) throw new Error('CFF index out of range');
  const count = (data[p]! << 8) | data[p + 1]!;
  if (count === 0) return { count: 0, at: () => p + 2, end: p + 2 };
  const size = data[p + 2]!;
  const offsets = p + 3;
  const base = offsets + (count + 1) * size - 1;
  if (size < 1 || size > 4 || base > data.length) throw new Error('Damaged CFF index');
  const at = (i: number): number => {
    let value = 0;
    for (let k = 0; k < size; k++) value = value * 256 + data[offsets + i * size + k]!;
    return Math.min(base + value, data.length);
  };
  return { count, at, end: at(count) };
}

/** Reads a DICT; two-byte operators get the key 1200 + second byte. */
function readDict(data: Uint8Array, p: number, end: number): Map<number, number[]> {
  const dict = new Map<number, number[]>();
  let operands: number[] = [];
  while (p < end) {
    const b = data[p++]!;
    if (b <= 21) {
      dict.set(b === 12 ? 1200 + (data[p++] ?? 0) : b, operands);
      operands = [];
    } else if (b === 28) {
      operands.push(((data[p]! << 24) | (data[p + 1]! << 16)) >> 16);
      p += 2;
    } else if (b === 29) {
      operands.push((data[p]! << 24) | (data[p + 1]! << 16) | (data[p + 2]! << 8) | data[p + 3]!);
      p += 4;
    } else if (b === 30) {
      // Real number: none of the values needed here are real, so only skip it.
      while (p < end && (data[p]! & 0x0f) !== 0x0f) p++;
      p++;
      operands.push(0);
    } else if (b >= 32 && b <= 246) operands.push(b - 139);
    else if (b >= 247 && b <= 250) operands.push((b - 247) * 256 + data[p++]! + 108);
    else if (b >= 251 && b <= 254) operands.push(-(b - 251) * 256 - data[p++]! - 108);
  }
  return dict;
}

function readCharset(data: Uint8Array, p: number, count: number, isCid: boolean): number[] {
  const ids = [0];
  if (p <= 2) {
    // Predefined: ISOAdobe is SID 1, 2, 3...; expert sets have no names worth editing with.
    for (let i = 1; i < count; i++) ids.push(p === 0 || isCid ? i : 0);
    return ids;
  }
  const format = data[p++]!;
  const u16 = (): number => {
    const value = (data[p]! << 8) | data[p + 1]!;
    p += 2;
    return value;
  };
  while (ids.length < count && p < data.length) {
    let id = u16();
    if (format === 0) ids.push(id);
    else for (let left = format === 1 ? data[p++]! : u16(); left >= 0 && ids.length < count; left--) ids.push(id++);
  }
  return ids;
}

function readEncoding(data: Uint8Array, p: number, names: readonly string[], text: (sid: number) => string): (string | undefined)[] {
  if (p === 0) return [...STANDARD_ENCODING];
  const encoding = new Array<string | undefined>(256).fill(undefined);
  if (p === 1) return encoding;
  const format = data[p++]!;
  let glyph = 1;
  if ((format & 0x7f) === 0) {
    for (let left = data[p++]!; left > 0; left--) encoding[data[p++]!] = names[glyph++];
  } else {
    for (let ranges = data[p++]!; ranges > 0; ranges--) {
      let code = data[p++]!;
      for (let left = data[p++]!; left >= 0; left--) encoding[code++ & 0xff] = names[glyph++];
    }
  }
  if (format & 0x80) {
    for (let left = data[p++]!; left > 0; left--) {
      const code = data[p]!;
      encoding[code] = text((data[p + 1]! << 8) | data[p + 2]!);
      p += 3;
    }
  }
  return encoding;
}
