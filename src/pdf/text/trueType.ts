/**
 * Reads TrueType and OpenType font programs: which characters they contain,
 * how wide glyphs are and whether a glyph has an outline (subsets often keep
 * the slot of a removed letter). Also makes subsets, so that a font the editor
 * adds to a document only brings the letters that are used.
 */
import { MAC_GLYPH_NAMES } from './data/encodings';

/** Big-endian reads that return 0 past the end instead of throwing: embedded fonts are often damaged. */
class Bytes {
  private readonly view: DataView;
  constructor(readonly data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  u8(p: number): number {
    return this.data[p] ?? 0;
  }
  u16(p: number): number {
    return p >= 0 && p + 2 <= this.data.length ? this.view.getUint16(p) : 0;
  }
  i16(p: number): number {
    return p >= 0 && p + 2 <= this.data.length ? this.view.getInt16(p) : 0;
  }
  u32(p: number): number {
    return p >= 0 && p + 4 <= this.data.length ? this.view.getUint32(p) : 0;
  }
}

interface Table {
  offset: number;
  length: number;
}

type GlyphMap = ReadonlyMap<number, number>;

const COMPOSITE = { wordArguments: 0x0001, scale: 0x0008, more: 0x0020, twoScales: 0x0040, twoByTwo: 0x0080 } as const;

export class TrueTypeFont {
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  readonly ascent: number;
  readonly descent: number;
  private readonly bytes: Bytes;
  private readonly longOffsets: boolean;
  private readonly metricCount: number;
  private readonly cmaps = new Map<string, GlyphMap>();
  private unicodeMap: GlyphMap | undefined;
  private glyphToUnicode: Map<number, number> | undefined;
  private names: (string | undefined)[] | undefined;
  private nameToGlyph: Map<string, number> | undefined;

  private constructor(
    data: Uint8Array,
    readonly tables: ReadonlyMap<string, Table>,
  ) {
    this.bytes = new Bytes(data);
    const head = tables.get('head')?.offset ?? -1;
    const hhea = tables.get('hhea')?.offset ?? -1;
    this.unitsPerEm = this.bytes.u16(head + 18) || 1000;
    this.longOffsets = this.bytes.u16(head + 50) !== 0;
    this.glyphCount = this.bytes.u16((tables.get('maxp')?.offset ?? -9) + 4);
    this.ascent = hhea < 0 ? 0 : this.bytes.i16(hhea + 4);
    this.descent = hhea < 0 ? 0 : this.bytes.i16(hhea + 6);
    this.metricCount = hhea < 0 ? 0 : this.bytes.u16(hhea + 34);
  }

  static parse(data: Uint8Array): TrueTypeFont | undefined {
    if (data.length < 12) return undefined;
    const bytes = new Bytes(data);
    const version = bytes.u32(0);
    // 1.0, 'true', 'OTTO' and 'ttcf' (the first font of a collection)
    if (version !== 0x00010000 && version !== 0x74727565 && version !== 0x4f54544f && version !== 0x74746366) return undefined;
    const base = version === 0x74746366 ? bytes.u32(12) : 0;
    const tables = new Map<string, Table>();
    const count = bytes.u16(base + 4);
    for (let i = 0; i < count; i++) {
      const p = base + 12 + i * 16;
      if (p + 16 > data.length) break;
      const tag = String.fromCharCode(data[p]!, data[p + 1]!, data[p + 2]!, data[p + 3]!);
      const offset = bytes.u32(p + 8);
      if (offset < data.length) tables.set(tag, { offset, length: Math.min(bytes.u32(p + 12), data.length - offset) });
    }
    return tables.size > 0 ? new TrueTypeFont(data, tables) : undefined;
  }

  /** The bytes of one table. */
  table(tag: string): Uint8Array | undefined {
    const table = this.tables.get(tag);
    return table && this.bytes.data.subarray(table.offset, table.offset + table.length);
  }

  /** A character map by platform and encoding, or undefined when the font has none. */
  cmap(platform: number, encoding: number): GlyphMap | undefined {
    const key = `${platform}/${encoding}`;
    let map = this.cmaps.get(key);
    if (!map) {
      const table = this.tables.get('cmap');
      if (!table) return undefined;
      const count = Math.min(this.bytes.u16(table.offset + 2), 64);
      for (let i = 0; i < count; i++) {
        const p = table.offset + 4 + i * 8;
        if (this.bytes.u16(p) === platform && this.bytes.u16(p + 2) === encoding) {
          map = this.readCmap(table.offset + this.bytes.u32(p + 4));
          this.cmaps.set(key, map);
          break;
        }
      }
    }
    return map;
  }

  private readCmap(p: number): GlyphMap {
    const { bytes } = this;
    const map = new Map<number, number>();
    const set = (code: number, glyph: number): void => {
      if (glyph > 0) map.set(code, glyph);
    };
    const format = bytes.u16(p);
    if (format === 0) {
      for (let code = 0; code < 256; code++) set(code, bytes.u8(p + 6 + code));
    } else if (format === 4) {
      const segments = bytes.u16(p + 6) / 2;
      const ends = p + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const offsets = deltas + segments * 2;
      for (let i = 0; i < segments; i++) {
        const start = bytes.u16(starts + i * 2);
        const end = bytes.u16(ends + i * 2);
        const delta = bytes.u16(deltas + i * 2);
        const offset = bytes.u16(offsets + i * 2);
        for (let code = start; code <= end && code !== 0xffff; code++) {
          if (offset === 0) set(code, (code + delta) & 0xffff);
          else {
            const glyph = bytes.u16(offsets + i * 2 + offset + (code - start) * 2);
            if (glyph) set(code, (glyph + delta) & 0xffff);
          }
        }
      }
    } else if (format === 6) {
      const first = bytes.u16(p + 6);
      const count = bytes.u16(p + 8);
      for (let i = 0; i < count; i++) set(first + i, bytes.u16(p + 10 + i * 2));
    } else if (format === 12) {
      const groups = Math.min(bytes.u32(p + 12), 20_000);
      for (let i = 0; i < groups; i++) {
        const start = bytes.u32(p + 16 + i * 12);
        const end = bytes.u32(p + 20 + i * 12);
        const glyph = bytes.u32(p + 24 + i * 12);
        for (let code = start; code <= end && code - start < 0x10000; code++) set(code, glyph + code - start);
      }
    }
    return map;
  }

  private get unicode(): GlyphMap {
    return (this.unicodeMap ??=
      this.cmap(3, 10) ?? this.cmap(0, 4) ?? this.cmap(0, 6) ?? this.cmap(3, 1) ?? this.cmap(0, 3) ?? this.cmap(0, 2) ?? this.cmap(0, 1) ?? this.cmap(0, 0) ?? new Map());
  }

  get hasUnicodeMap(): boolean {
    return this.unicode.size > 0;
  }

  /** All characters the font maps to a glyph. */
  characters(): Iterable<number> {
    return this.unicode.keys();
  }

  /** Glyph number for a character, 0 when the font has none. */
  glyphForUnicode(codePoint: number): number {
    return this.unicode.get(codePoint) ?? 0;
  }

  /** The character a glyph shows, when exactly the font's own map says so. */
  unicodeForGlyph(glyph: number): number | undefined {
    if (!this.glyphToUnicode) {
      this.glyphToUnicode = new Map();
      for (const [code, g] of this.unicode) {
        const known = this.glyphToUnicode.get(g);
        // Prefer ordinary characters over compatibility and private ones.
        if (known === undefined || (known >= 0xe000 && code < known)) this.glyphToUnicode.set(g, code);
      }
    }
    return this.glyphToUnicode.get(glyph);
  }

  /** PostScript names by glyph number, from the `post` table. */
  private get glyphNames(): readonly (string | undefined)[] {
    if (!this.names) {
      this.names = [];
      const post = this.tables.get('post');
      const { bytes } = this;
      const version = post ? bytes.u32(post.offset) : 0;
      if (version === 0x00010000) this.names = [...MAC_GLYPH_NAMES];
      else if (post && version === 0x00020000) {
        const count = bytes.u16(post.offset + 32);
        const custom: string[] = [];
        const end = post.offset + post.length;
        for (let p = post.offset + 34 + count * 2; p < end; ) {
          const length = bytes.u8(p);
          custom.push(String.fromCharCode(...bytes.data.subarray(p + 1, Math.min(p + 1 + length, end))));
          p += length + 1;
        }
        for (let glyph = 0; glyph < count; glyph++) {
          const index = bytes.u16(post.offset + 34 + glyph * 2);
          this.names.push(index < 258 ? MAC_GLYPH_NAMES[index] : custom[index - 258]);
        }
      }
    }
    return this.names;
  }

  glyphName(glyph: number): string | undefined {
    return this.glyphNames[glyph];
  }

  /** Glyph number by PostScript name, 0 when unknown. */
  glyphByName(name: string): number {
    if (!this.nameToGlyph) {
      this.nameToGlyph = new Map();
      this.glyphNames.forEach((n, i) => n && !this.nameToGlyph!.has(n) && this.nameToGlyph!.set(n, i));
    }
    return this.nameToGlyph.get(name) ?? 0;
  }

  /** Advance width in font units. */
  advance(glyph: number): number {
    const hmtx = this.tables.get('hmtx');
    if (!hmtx || this.metricCount === 0) return 0;
    return this.bytes.u16(hmtx.offset + Math.min(glyph, this.metricCount - 1) * 4);
  }

  /** Byte range of a glyph's outline within `glyf`; empty when it draws nothing. */
  outline(glyph: number): Table {
    const loca = this.tables.get('loca');
    const glyf = this.tables.get('glyf');
    if (!loca || !glyf || glyph < 0 || glyph >= this.glyphCount) return { offset: 0, length: 0 };
    const at = (i: number): number => (this.longOffsets ? this.bytes.u32(loca.offset + i * 4) : this.bytes.u16(loca.offset + i * 2) * 2);
    const start = at(glyph);
    const end = at(glyph + 1);
    return end > start && start < glyf.length ? { offset: glyf.offset + start, length: Math.min(end, glyf.length) - start } : { offset: 0, length: 0 };
  }

  get hasOutlines(): boolean {
    return this.tables.has('glyf') && this.tables.has('loca');
  }

  hasOutline(glyph: number): boolean {
    // A glyph with zero contours and no components is as good as empty.
    const { offset, length } = this.outline(glyph);
    return length > 10 && this.bytes.i16(offset) !== 0;
  }

  /** The glyphs a composite glyph is made of (directly). */
  componentsOf(glyph: number): number[] {
    const { offset, length } = this.outline(glyph);
    const parts: number[] = [];
    if (length < 10 || this.bytes.i16(offset) >= 0) return parts;
    for (let p = offset + 10; p < offset + length; ) {
      const flags = this.bytes.u16(p);
      parts.push(this.bytes.u16(p + 2));
      p += 4 + (flags & COMPOSITE.wordArguments ? 4 : 2);
      if (flags & COMPOSITE.scale) p += 2;
      else if (flags & COMPOSITE.twoScales) p += 4;
      else if (flags & COMPOSITE.twoByTwo) p += 8;
      if (!(flags & COMPOSITE.more)) break;
    }
    return parts;
  }
}

/** Tables a PDF viewer needs to draw glyphs by number. */
const SUBSET_TABLES = ['cvt ', 'fpgm', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'prep'];

/**
 * A copy of the font that contains only the given glyphs (and the parts they
 * are built from). Glyph numbers stay the same.
 */
export function subsetTrueType(data: Uint8Array, glyphs: ReadonlySet<number>): Uint8Array | undefined {
  const font = TrueTypeFont.parse(data);
  if (!font?.hasOutlines) return undefined;
  const keep = new Set<number>([0]);
  const queue = [...glyphs];
  while (queue.length > 0) {
    const glyph = queue.pop()!;
    if (glyph >= font.glyphCount || (keep.has(glyph) && glyph !== 0)) continue;
    keep.add(glyph);
    queue.push(...font.componentsOf(glyph).filter((part) => !keep.has(part)));
  }
  const count = Math.max(...keep) + 1;

  const outlines: Uint8Array[] = [];
  const offsets: number[] = [0];
  let size = 0;
  for (let glyph = 0; glyph < count; glyph++) {
    if (keep.has(glyph)) {
      const { offset, length } = font.outline(glyph);
      const padded = new Uint8Array((length + 3) & ~3);
      padded.set(data.subarray(offset, offset + length));
      outlines.push(padded);
      size += padded.length;
    }
    offsets.push(size);
  }
  const glyf = new Uint8Array(size);
  let p = 0;
  for (const outline of outlines) {
    glyf.set(outline, p);
    p += outline.length;
  }
  const long = size > 0x1fffe;
  const loca = new Uint8Array((count + 1) * (long ? 4 : 2));
  const locaView = new DataView(loca.buffer);
  offsets.forEach((offset, i) => (long ? locaView.setUint32(i * 4, offset) : locaView.setUint16(i * 2, offset / 2)));

  const hmtx = new Uint8Array(count * 4);
  const hmtxView = new DataView(hmtx.buffer);
  const source = font.table('hmtx');
  for (const glyph of keep) {
    hmtxView.setUint16(glyph * 4, font.advance(glyph));
    hmtxView.setInt16(glyph * 4 + 2, source ? sideBearing(font, source, glyph) : 0);
  }

  const patched = (tag: string, change: (view: DataView) => void): Uint8Array | undefined => {
    const table = font.table(tag)?.slice();
    if (table) change(new DataView(table.buffer));
    return table;
  };
  const tables: Record<string, Uint8Array | undefined> = {
    glyf,
    loca,
    hmtx,
    head: patched('head', (view) => {
      view.setUint32(8, 0);
      view.setInt16(50, long ? 1 : 0);
    }),
    hhea: patched('hhea', (view) => view.setUint16(34, count)),
    maxp: patched('maxp', (view) => view.setUint16(4, count)),
  };
  return writeFont(SUBSET_TABLES.flatMap((tag) => {
    const table = tables[tag] ?? font.table(tag);
    return table?.length ? [[tag, table] as const] : [];
  }));
}

/**
 * A font for text that is not meant to be seen: glyph 0 is empty, and the
 * others are boxes of these widths (in thousandths), so that found text can be
 * marked.
 */
export function boxFont(widths: readonly number[]): Uint8Array {
  const [EM, TOP, BOTTOM] = [1000, 800, -200];
  const table = (size: number, fields: readonly (readonly [offset: number, value: number])[]): Uint8Array => {
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    for (const [offset, value] of fields) view.setUint16(offset, value & 0xffff);
    return bytes;
  };
  const words = (values: readonly number[]): Uint8Array => table(values.length * 2, values.map((value, i) => [i * 2, value]));
  // One contour of four points. Their distances are given in full (flag 1).
  const height = TOP - BOTTOM;
  const boxes = widths.flatMap((width) => [1, 0, BOTTOM, width, TOP, 3, 0, 0x0101, 0x0101, 0, 0, width, 0, BOTTOM, height, 0, -height, 0]);
  const count = widths.length + 1;
  const length = boxes.length / Math.max(1, widths.length);
  return writeFont([
    ['glyf', words(boxes)],
    ['head', table(54, [[0, 1], [12, 0x5f0f], [14, 0x3cf5], [18, EM], [38, BOTTOM], [40, EM], [42, TOP], [46, 8], [48, 2]])],
    ['hhea', table(36, [[0, 1], [4, TOP], [6, BOTTOM], [10, EM], [18, 1], [34, count]])],
    ['hmtx', words([0, ...widths].flatMap((width) => [width, 0]))],
    // In units of two bytes. The first glyph has none.
    ['loca', words([0, ...Array.from({ length: count }, (_, i) => i * length)])],
    ['maxp', table(32, [[0, 1], [4, count], [6, 4], [8, 1], [14, 2]])],
  ]);
}

function sideBearing(font: TrueTypeFont, hmtx: Uint8Array, glyph: number): number {
  const bytes = new Bytes(hmtx);
  const hhea = font.table('hhea');
  const metrics = hhea ? new Bytes(hhea).u16(34) : 0;
  return glyph < metrics ? bytes.i16(glyph * 4 + 2) : bytes.i16(metrics * 4 + (glyph - metrics) * 2);
}

function checksum(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum = (sum + (((data[i] ?? 0) << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0))) >>> 0;
  }
  return sum;
}

function writeFont(tables: readonly (readonly [string, Uint8Array])[]): Uint8Array {
  const directory = 12 + tables.length * 16;
  const total = tables.reduce((sum, [, table]) => sum + ((table.length + 3) & ~3), directory);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const power = 2 ** Math.floor(Math.log2(tables.length));
  view.setUint32(0, 0x00010000);
  view.setUint16(4, tables.length);
  view.setUint16(6, power * 16);
  view.setUint16(8, Math.log2(power));
  view.setUint16(10, (tables.length - power) * 16);
  let offset = directory;
  let headAt = -1;
  tables.forEach(([tag, table], i) => {
    const p = 12 + i * 16;
    for (let c = 0; c < 4; c++) out[p + c] = tag.charCodeAt(c);
    view.setUint32(p + 4, checksum(table));
    view.setUint32(p + 8, offset);
    view.setUint32(p + 12, table.length);
    out.set(table, offset);
    if (tag === 'head') headAt = offset;
    offset += (table.length + 3) & ~3;
  });
  if (headAt >= 0) view.setUint32(headAt + 8, (0xb1b0afba - checksum(out)) >>> 0);
  return out;
}
