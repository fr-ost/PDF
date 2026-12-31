/**
 * A font as a PDF page uses it: turns the bytes of a string into glyphs with
 * text and widths, and turns new text back into bytes of the same font.
 *
 * Writing is the careful direction. Most PDFs embed only the letters they
 * use, and an encoding may name letters the font program does not contain, so
 * `encode` only offers a code when the glyph is known to exist: because the
 * font program has an outline for it or because the document already uses it.
 */
import { PDFArray, PDFDict, PDFName, PDFStream, PDFString, PDFHexString, type PDFRef } from '@cantoo/pdf-lib';
import { Font, FontNames } from '@cantoo/pdf-lib/standard-fonts';
import { CffFont } from './cff';
import { CMap, loadPredefinedCMap, parseCMap, type CMapLoader } from './cmap';
import {
  MAC_ROMAN_ENCODING,
  STANDARD_ENCODING,
  SYMBOL_ENCODING,
  WIN_ANSI_ENCODING,
  ZAPF_DINGBATS_ENCODING,
} from './data/encodings';
import { expandLigatures, glyphNameToText } from './glyphNames';
import { asName, asNumber, getArray, getDict, getName, getNumber, getNumbers, getStream, lookup, streamBytes } from './pdfObjects';
import { TrueTypeFont } from './trueType';
import { Type1Font } from './type1';

export interface FontGlyph {
  code: number;
  /** Bytes the code takes up in the string. */
  length: number;
  /** Undefined when the file does not say which character the glyph shows. */
  text: string | undefined;
  /** Advance as a fraction of the font size (along the line; negative-down for vertical fonts). */
  width: number;
}

export interface EncodedGlyph extends FontGlyph {
  text: string;
}

type Encoding = readonly (string | undefined)[];
type Program = { trueType?: TrueTypeFont; cff?: CffFont; type1?: Type1Font };

const BASE_ENCODINGS: Record<string, Encoding> = {
  WinAnsiEncoding: WIN_ANSI_ENCODING,
  MacRomanEncoding: MAC_ROMAN_ENCODING,
  StandardEncoding: STANDARD_ENCODING,
};

const FLAG = { fixedPitch: 1, serif: 1 << 1, symbolic: 1 << 2, italic: 1 << 6, forceBold: 1 << 18 } as const;

/** Glyph identifiers are two-byte numbers. */
const MAX_CID = 0xffff;

/** Text that cannot be typed or shown: control characters, "unknown" and noncharacters. */
const isMeaningless = (text: string): boolean => /^[\p{Cc}\ufffd\uffff\ufffe\ufeff]*$/u.test(text);

const stripSubsetTag = (base: string): string => base.replace(/^[A-Z]{6}\+/, '');

interface FontInit {
  key: string;
  dict: PDFDict;
  ref: PDFRef | undefined;
  cmap: CMap | undefined;
  toUnicode: ReadonlyMap<number, string>;
  /** CID to text for the standard Chinese, Japanese and Korean glyph sets. */
  collection: CMap | undefined;
}

export class PdfFont {
  /** Identifies the font within the document. */
  readonly key: string;
  readonly dict: PDFDict;
  readonly ref: PDFRef | undefined;
  readonly kind: 'simple' | 'composite' | 'type3';
  /** PostScript name without the subset tag. */
  readonly baseName: string;
  readonly family: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly serif: boolean;
  readonly mono: boolean;
  readonly symbolic: boolean;
  readonly embedded: boolean;
  readonly vertical: boolean;
  /** Height above and depth below the baseline, as fractions of the font size (descent is negative). */
  readonly ascent: number;
  readonly descent: number;

  private readonly cmap: CMap | undefined;
  private readonly toUnicode: ReadonlyMap<number, string>;
  private readonly collection: CMap | undefined;
  private readonly descendant: PDFDict | undefined;
  private readonly descriptor: PDFDict | undefined;
  private readonly widths = new Map<number, number>();
  private readonly defaultWidth: number;
  private readonly unit: number;
  private readonly hasEncoding: boolean;
  private readonly differences = new Map<number, string>();
  private readonly baseEncoding: Encoding | undefined;
  private readonly used = new Set<number>();
  private readonly glyphs = new Map<number, FontGlyph>();
  private loadedProgram: Program | undefined;
  private cidToGid: Uint8Array | undefined | null = null;
  private reverse: Map<string, number[]> | undefined;
  private longestText = 1;
  private standardMetrics: Font | undefined;

  constructor(init: FontInit) {
    this.key = init.key;
    this.dict = init.dict;
    this.ref = init.ref;
    this.cmap = init.cmap;
    this.toUnicode = init.toUnicode;
    this.collection = init.collection;
    const subtype = getName(this.dict, 'Subtype');
    this.kind = subtype === 'Type0' ? 'composite' : subtype === 'Type3' ? 'type3' : 'simple';
    this.descendant = this.kind === 'composite' ? firstDict(getArray(this.dict, 'DescendantFonts')) : undefined;
    this.descriptor = getDict(this.descendant ?? this.dict, 'FontDescriptor');
    this.vertical = this.cmap?.vertical ?? false;

    this.baseName = stripSubsetTag(getName(this.descendant, 'BaseFont') ?? getName(this.dict, 'BaseFont') ?? getName(this.descriptor, 'FontName') ?? getName(this.dict, 'Name') ?? '');
    const flags = getNumber(this.descriptor, 'Flags') ?? 0;
    this.symbolic = (flags & FLAG.symbolic) !== 0 && (flags & 32) === 0;
    this.embedded = ['FontFile', 'FontFile2', 'FontFile3'].some((key) => getStream(this.descriptor, key));
    this.family = familyName(this.baseName);
    this.bold = isBoldName(this.baseName) || (flags & FLAG.forceBold) !== 0 || (getNumber(this.descriptor, 'FontWeight') ?? 400) >= 600;
    this.italic = isItalicName(this.baseName) || (flags & FLAG.italic) !== 0 || Math.abs(getNumber(this.descriptor, 'ItalicAngle') ?? 0) > 2;
    this.mono = isMonoName(this.baseName) || (flags & FLAG.fixedPitch) !== 0;
    this.serif = !this.mono && (isSerifName(this.baseName) || ((flags & FLAG.serif) !== 0 && !/sans|arial|helvet|verdana|tahoma|calibri|segoe/i.test(this.baseName)));

    const matrix = this.kind === 'type3' ? getNumbers(this.dict, 'FontMatrix', 6) : undefined;
    this.unit = matrix ? Math.abs(matrix[0]!) || Math.abs(matrix[1]!) || 0.001 : 0.001;
    this.defaultWidth = this.readWidths();
    [this.ascent, this.descent] = this.readVerticalExtent(matrix);

    const encoding = lookup(this.dict, 'Encoding');
    const encodingDict = encoding instanceof PDFDict ? encoding : undefined;
    const encodingName = asName(encoding) ?? getName(encodingDict, 'BaseEncoding');
    this.baseEncoding = encodingName ? BASE_ENCODINGS[encodingName] : undefined;
    this.hasEncoding = this.baseEncoding !== undefined || encodingDict !== undefined;
    this.readDifferences(getArray(encodingDict, 'Differences'));
  }

  // --- Reading -----------------------------------------------------------------

  /** Splits a string into glyphs. */
  decode(bytes: Uint8Array): FontGlyph[] {
    const glyphs: FontGlyph[] = [];
    if (this.kind !== 'composite' || !this.cmap) {
      for (const code of bytes) glyphs.push(this.glyph(code, 1));
      return glyphs;
    }
    for (let p = 0; p < bytes.length; ) {
      const { code, length } = this.cmap.read(bytes, p);
      glyphs.push(this.glyph(code, length));
      p += length;
    }
    return glyphs;
  }

  private glyph(code: number, length: number): FontGlyph {
    // Codes of different lengths can have the same value in mixed-width maps.
    const key = code * 8 + length;
    let glyph = this.glyphs.get(key);
    if (!glyph) {
      glyph = { code, length, text: this.textOf(code), width: this.widthOf(code) };
      this.glyphs.set(key, glyph);
    }
    return glyph;
  }

  /** Remembers that the document draws this code, which proves that it works. */
  markUsed(code: number): void {
    this.used.add(code);
  }

  private textOf(code: number): string | undefined {
    const mapped = this.toUnicode.get(code);
    if (mapped !== undefined && !isMeaningless(mapped)) return expandLigatures(mapped);
    const text = this.kind === 'composite' ? this.compositeText(code) : this.simpleText(code);
    return text !== undefined && !isMeaningless(text) ? expandLigatures(text) : undefined;
  }

  private simpleText(code: number): string | undefined {
    const glyphName = this.nameOf(code);
    if (glyphName) {
      const text = glyphNameToText(glyphName, this.isDingbats);
      if (text !== undefined) return text;
    }
    const { trueType } = this.program;
    return (trueType && trueTypeText(trueType, this.trueTypeGlyph(code))) ?? (glyphName ? numberedGlyphText(glyphName) : undefined);
  }

  private compositeText(code: number): string | undefined {
    const cid = this.cmap?.cid(code) ?? 0;
    const known = this.collection?.text.get(cid);
    if (known !== undefined) return known;
    if (!this.descendant) return undefined;
    const { trueType, cff } = this.program;
    const text = trueType && trueTypeText(trueType, this.glyphIndex(cid));
    if (text !== undefined) return text;
    if (cff && !cff.isCid) {
      const glyphName = cff.glyphName(cid);
      if (glyphName) return glyphNameToText(glyphName);
    }
    return undefined;
  }

  /** The glyph name a simple font assigns to a code. */
  private nameOf(code: number): string | undefined {
    const named = this.differences.get(code);
    if (named !== undefined) return named;
    if (this.baseEncoding) return this.baseEncoding[code];
    if (this.isDingbats && !this.embedded) return ZAPF_DINGBATS_ENCODING[code];
    if (/^symbol/i.test(this.baseName) && !this.embedded) return SYMBOL_ENCODING[code];
    const { cff, type1, trueType } = this.program;
    const builtIn = cff && !cff.isCid ? cff.encoding : type1?.encoding;
    if (builtIn?.[code]) return builtIn[code];
    if (trueType && this.symbolic) return trueType.hasUnicodeMap ? undefined : MAC_ROMAN_ENCODING[code];
    return STANDARD_ENCODING[code];
  }

  private get isDingbats(): boolean {
    return /dingbats|wingdings/i.test(this.baseName);
  }

  private widthOf(code: number): number {
    const key = this.kind === 'composite' ? (this.cmap?.cid(code) ?? 0) : code;
    const width = this.widths.get(key);
    if (width !== undefined) return width;
    if (this.kind === 'simple' && this.widths.size === 0) {
      this.standardMetrics ??= Font.load(standardFontFor(this));
      const standard = this.standardMetrics.getWidthOfGlyph(this.nameOf(code) ?? '');
      if (typeof standard === 'number') return standard / 1000;
    }
    return this.defaultWidth;
  }

  /** Fills `widths` and returns the width of every other glyph. */
  private readWidths(): number {
    if (this.kind === 'composite') {
      const vertical = this.vertical;
      const list = getArray(this.descendant, vertical ? 'W2' : 'W');
      const step = vertical ? 3 : 1; // W2 has the advance and a position vector
      const set = (cid: number, value: number | undefined): void => {
        if (value !== undefined && cid >= 0 && cid <= MAX_CID) this.widths.set(cid, value / 1000);
      };
      const at = (i: number): unknown => list?.lookup(i);
      for (let i = 0; list && i < list.size(); ) {
        const first = asNumber(at(i)) ?? 0;
        const next = at(i + 1);
        if (next instanceof PDFArray) {
          for (let k = 0; k * step < next.size(); k++) set(first + k, asNumber(next.lookup(k * step)));
          i += 2;
        } else {
          const last = Math.min(asNumber(next) ?? first, MAX_CID);
          const value = asNumber(at(i + 2));
          for (let cid = Math.max(first, 0); cid <= last; cid++) set(cid, value);
          i += 2 + step;
        }
      }
      if (vertical) return (getNumbers(this.descendant, 'DW2', 2)?.[1] ?? -1000) / 1000;
      return (getNumber(this.descendant, 'DW') ?? 1000) / 1000;
    }
    const first = getNumber(this.dict, 'FirstChar') ?? 0;
    const list = getArray(this.dict, 'Widths');
    for (let i = 0; list && i < Math.min(list.size(), 256); i++) {
      const width = asNumber(list.lookup(i));
      if (width !== undefined) this.widths.set(first + i, this.kind === 'type3' ? width * this.unit : width / 1000);
    }
    return this.kind === 'type3' ? 0 : (getNumber(this.descriptor, 'MissingWidth') ?? 0) / 1000;
  }

  private readVerticalExtent(type3Matrix: number[] | undefined): [number, number] {
    const box = getNumbers(this.kind === 'type3' ? this.dict : this.descriptor, 'FontBBox', 4);
    let ascent = (getNumber(this.descriptor, 'Ascent') ?? 0) / 1000;
    let descent = (getNumber(this.descriptor, 'Descent') ?? 0) / 1000;
    if (type3Matrix && box) {
      ascent = Math.max(box[1]!, box[3]!) * Math.abs(type3Matrix[3]!);
      descent = Math.min(box[1]!, box[3]!) * Math.abs(type3Matrix[3]!);
    }
    if (descent > 0) descent = -descent; // a common mistake
    if (ascent < 0.4 || ascent > 1.4) ascent = box && box[3]! / 1000 >= 0.6 && box[3]! / 1000 <= 1.2 ? box[3]! / 1000 : 0.9;
    if (descent > -0.05 || descent < -0.6) descent = -0.22;
    return [ascent, descent];
  }

  private readDifferences(list: PDFArray | undefined): void {
    let code = 0;
    for (let i = 0; list && i < list.size(); i++) {
      const item = list.lookup(i);
      const number = asNumber(item);
      if (number !== undefined) code = number;
      else if (item instanceof PDFName) this.differences.set(code++, item.decodeText());
    }
  }

  // --- Font program --------------------------------------------------------------

  /** The embedded font program; empty when there is none or it cannot be read. */
  private get program(): Program {
    if (!this.loadedProgram) {
      this.loadedProgram = {};
      for (const key of ['FontFile2', 'FontFile3', 'FontFile']) {
        const data = streamBytes(getStream(this.descriptor, key));
        if (!data) continue;
        this.loadedProgram = readProgram(data);
        break;
      }
    }
    return this.loadedProgram;
  }

  /** Composite fonts: CID to glyph number of the program. */
  private glyphIndex(cid: number): number {
    if (this.cidToGid === null) {
      const map = lookup(this.descendant, 'CIDToGIDMap');
      this.cidToGid = map instanceof PDFStream ? streamBytes(map) : undefined;
    }
    if (!this.cidToGid) return cid;
    return ((this.cidToGid[cid * 2] ?? 0) << 8) | (this.cidToGid[cid * 2 + 1] ?? 0);
  }

  /** Simple TrueType fonts: code to glyph number. */
  private trueTypeGlyph(code: number): number {
    const { trueType } = this.program;
    if (!trueType) return 0;
    const glyphName = this.differences.get(code) ?? this.baseEncoding?.[code] ?? (this.symbolic ? undefined : STANDARD_ENCODING[code]);
    if (glyphName && !(this.symbolic && !this.hasEncoding)) {
      const text = glyphNameToText(glyphName);
      const cp = text && [...text].length === 1 ? text.codePointAt(0)! : undefined;
      const byUnicode = cp === undefined ? 0 : (trueType.cmap(3, 1)?.get(cp) ?? trueType.glyphForUnicode(cp));
      if (byUnicode) return byUnicode;
      const macCode = MAC_ROMAN_ENCODING.indexOf(glyphName);
      const byMac = macCode >= 0 ? trueType.cmap(1, 0)?.get(macCode) : undefined;
      if (byMac) return byMac;
      const byName = trueType.glyphByName(glyphName);
      if (byName) return byName;
    }
    const symbol = trueType.cmap(3, 0);
    return symbol?.get(code) ?? symbol?.get(0xf000 + code) ?? symbol?.get(0xf100 + code) ?? trueType.cmap(1, 0)?.get(code) ?? 0;
  }

  /** Whether the program has an outline for a code. Fonts that are not embedded are assumed complete. */
  private hasGlyph(code: number): boolean {
    if (this.kind === 'type3') {
      const glyphName = this.nameOf(code);
      return glyphName !== undefined && getStream(getDict(this.dict, 'CharProcs'), glyphName) !== undefined;
    }
    if (!this.embedded) return this.kind === 'composite' || this.nameOf(code) !== undefined;
    const { trueType, cff, type1 } = this.program;
    if (this.kind === 'composite') {
      const cid = this.cmap?.cid(code);
      if (cid === undefined) return false;
      if (trueType?.hasOutlines) return trueType.hasOutline(this.glyphIndex(cid));
      if (cff) return cff.hasOutline(cff.isCid ? cff.glyphByCid(cid) : this.glyphIndex(cid));
      return false;
    }
    if (trueType?.hasOutlines) return trueType.hasOutline(this.trueTypeGlyph(code));
    const glyphName = this.nameOf(code);
    if (!glyphName) return false;
    if (cff) return !cff.isCid && cff.hasOutline(cff.glyphByName(glyphName));
    return type1?.has(glyphName) ?? false;
  }

  // --- Writing -------------------------------------------------------------------

  /** Whether new text may use this code. */
  private canWrite(code: number, text: string): boolean {
    if (this.used.has(code)) return true;
    const isSpace = /^\s+$/u.test(text);
    if (this.widthOf(code) <= 0 && !/^\p{M}+$/u.test(text)) return false;
    // A space has no outline, so only its width can vouch for it.
    if (isSpace) return this.kind !== 'type3' && (!this.embedded || this.hasExplicitWidth(code));
    return this.hasGlyph(code);
  }

  private hasExplicitWidth(code: number): boolean {
    return this.widths.has(this.kind === 'composite' ? (this.cmap?.cid(code) ?? -1) : code);
  }

  private get codesByText(): Map<string, number[]> {
    if (!this.reverse) {
      this.reverse = new Map();
      const add = (code: number): void => {
        const text = this.textOf(code);
        if (text === undefined) return;
        const codes = this.reverse!.get(text);
        if (codes) codes.push(code);
        else this.reverse!.set(text, [code]);
        if (text.length > this.longestText && text.length <= 4) this.longestText = text.length;
      };
      if (this.kind !== 'composite') for (let code = 0; code < 256; code++) add(code);
      else {
        const codes = new Set<number>([...this.toUnicode.keys(), ...this.used]);
        if (this.cmap && this.collection) for (const { code } of this.cmap.codes()) codes.add(code);
        for (const code of [...codes].sort((a, b) => a - b)) add(code);
      }
    }
    return this.reverse;
  }

  /** The code that writes exactly this text as one glyph. */
  private codeFor(text: string): number | undefined {
    let codes = this.codesByText.get(text);
    if (!codes && text === '\u00a0') codes = this.codesByText.get(' ');
    if (!codes && text === '\u00ad') codes = this.codesByText.get('-');
    return codes?.find((code) => this.used.has(code)) ?? codes?.find((code) => this.canWrite(code, text));
  }

  /** Width of the font's space in ems; undefined when it has none. */
  get spaceWidth(): number | undefined {
    const code = this.codesByText.get(' ')?.find((c) => this.used.has(c) || this.hasExplicitWidth(c));
    return code === undefined ? undefined : this.widthOf(code);
  }

  /**
   * Glyphs that write the text with this font, or undefined when any part of
   * it is missing. Uses the font's ligatures unless `ligatures` is false.
   */
  encode(text: string, ligatures = true): EncodedGlyph[] | undefined {
    const out: EncodedGlyph[] = [];
    void this.codesByText; // sets longestText
    for (let p = 0; p < text.length; ) {
      const single = String.fromCodePoint(text.codePointAt(p)!).length;
      let glyph: EncodedGlyph | undefined;
      for (let size = ligatures ? Math.min(this.longestText, text.length - p) : single; size >= single && !glyph; size--) {
        const piece = text.slice(p, p + size);
        const code = this.codeFor(piece);
        if (code !== undefined) glyph = { code, length: this.kind === 'composite' ? (this.cmap?.lengthOf(code) ?? 2) : 1, width: this.widthOf(code), text: piece };
      }
      if (!glyph) return undefined;
      out.push(glyph);
      p += glyph.text.length;
    }
    return out;
  }
}

/** What a glyph shows according to the font program: by its character map, else by its name. */
function trueTypeText(font: TrueTypeFont, glyph: number): string | undefined {
  if (glyph === 0) return undefined;
  const cp = font.unicodeForGlyph(glyph);
  if (cp !== undefined && cp < 0xe000) return String.fromCodePoint(cp);
  const glyphName = font.glyphName(glyph);
  return glyphName ? glyphNameToText(glyphName) : undefined;
}

function firstDict(array: PDFArray | undefined): PDFDict | undefined {
  const value = array && array.size() > 0 ? array.lookup(0) : undefined;
  return value instanceof PDFDict ? value : undefined;
}

function readProgram(data: Uint8Array): Program {
  const trueType = TrueTypeFont.parse(data);
  if (trueType) {
    const table = trueType.table('CFF ');
    const cff = table && CffFont.parse(table);
    return cff ? { trueType, cff } : { trueType };
  }
  const type1 = Type1Font.parse(data);
  if (type1) return { type1 };
  const cff = CffFont.parse(data);
  return cff ? { cff } : {};
}

/** Names like "g41", "C65" or "G41" that some producers use for renumbered glyphs. */
function numberedGlyphText(glyphName: string): string | undefined {
  let code = 0;
  if (/^G[0-9A-Fa-f]{2}$/.test(glyphName)) code = Number.parseInt(glyphName.slice(1), 16);
  else if (/^g[0-9A-Fa-f]{4}$/.test(glyphName)) code = Number.parseInt(glyphName.slice(1), 16);
  else if (/^[Cc]\d{2,3}$/.test(glyphName)) code = Number(glyphName.slice(1));
  return code >= 0x20 ? String.fromCodePoint(code) : undefined;
}

export async function loadPdfFont(dict: PDFDict, ref: PDFRef | undefined, load: CMapLoader): Promise<PdfFont> {
  const read = async (key: string): Promise<CMap | undefined> => {
    const value = lookup(dict, key);
    const known = asName(value);
    if (known !== undefined) return loadPredefinedCMap(known, load);
    const data = value instanceof PDFStream ? streamBytes(value) : undefined;
    if (!data) return undefined;
    const map = await parseCMap(data, load);
    const parent = value instanceof PDFStream ? getName(value.dict, 'UseCMap') : undefined;
    const base = parent ? await loadPredefinedCMap(parent, load) : undefined;
    if (base) map.extend(base);
    if (value instanceof PDFStream && getNumber(value.dict, 'WMode') === 1) map.vertical = true;
    return map;
  };

  let cmap: CMap | undefined;
  let collection: CMap | undefined;
  if (getName(dict, 'Subtype') === 'Type0') {
    cmap = await read('Encoding');
    if (!cmap || !cmap.hasCodespaces) cmap = await loadPredefinedCMap('Identity-H', load);
    const info = getDict(firstDict(getArray(dict, 'DescendantFonts')), 'CIDSystemInfo');
    const ordering = lookup(info, 'Ordering');
    const set = ordering instanceof PDFString || ordering instanceof PDFHexString ? ordering.decodeText() : '';
    if (['GB1', 'CNS1', 'Japan1', 'Korea1'].includes(set)) collection = await loadPredefinedCMap(`Adobe-${set}-UCS2`, load);
  }
  const toUnicode = await read('ToUnicode');
  let text: ReadonlyMap<number, string> = toUnicode?.text ?? new Map();
  if (toUnicode?.identity) text = new IdentityText();
  return new PdfFont({ key: ref ? `${ref.objectNumber}.${ref.generationNumber}` : `inline-${inlineKey(dict)}`, dict, ref, cmap, toUnicode: text, collection });
}

/** /ToUnicode /Identity-H: the code is the character. */
class IdentityText extends Map<number, string> {
  override get(code: number): string | undefined {
    return code >= 0x20 && code < 0xd800 ? String.fromCharCode(code) : undefined;
  }
}

const inlineKeys = new WeakMap<PDFDict, number>();
let nextInlineKey = 1;
function inlineKey(dict: PDFDict): number {
  let key = inlineKeys.get(dict);
  if (key === undefined) {
    key = nextInlineKey++;
    inlineKeys.set(dict, key);
  }
  return key;
}

// --- Names -------------------------------------------------------------------------

// TeX fonts say nothing in plain words: CMBX is bold, CMTI italic, CMTT typewriter.
const isBoldName = (base: string): boolean => /bold|black|heavy|demi|-medi(?!um)|^(cmbx|cmb\d|sfbx|sfbi|cmssbx)/i.test(base);
const isItalicName = (base: string): boolean => /ital|obli|slant|^(cmti|cmsl|cmmi|cmbxti|sfti|sfsl|sfbi)|-(bold)?it$/i.test(base);
const isMonoName = (base: string): boolean => /courier|consol|mono(?!type)|typewriter|menlo|cousine|lucidacons|nimbusmon|^(cmtt|cmsltt|sftt)/i.test(base);
const isSerifName = (base: string): boolean =>
  /times|tinos|georgia|garamond|cambria|caladea|minion|palatino|bookman|century|caslon|didot|bodoni|baskerville|nimbusrom|serif(?!sans)|roman|charter|utopia|^(cm(?!ss|tt)|sfrm|sfbx|sfti)/i.test(base) && !/sans/i.test(base);

/** A readable family name: "TimesNewRomanPS-BoldMT" becomes "Times New Roman". */
export function familyName(base: string): string {
  let family = base.split(',')[0]!.replace(/[-_ ]?(?:(?:semi|extra|ultra|demi)?(?:bold|light)|black|heavy|medium|regular|regu|medi|roman(?=$|MT)|normal|book|italic|ital|oblique|obli|it)+(?=$|MT|PS|Std|Pro)/gi, (match, offset: number) =>
    offset === 0 ? match : '',
  );
  family = family.replace(/(?:PS)?MT$|PS$/g, '').replace(/[-_]+/g, ' ');
  family = family.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2');
  return family.trim() || base;
}

/** The built-in font whose metrics stand in for a font without /Widths. */
function standardFontFor(font: { baseName: string; bold: boolean; italic: boolean; serif: boolean; mono: boolean }): FontNames {
  if (/^symbol/i.test(font.baseName)) return FontNames.Symbol;
  if (/dingbats|wingdings/i.test(font.baseName)) return FontNames.ZapfDingbats;
  const pick = (regular: FontNames, bold: FontNames, italic: FontNames, both: FontNames): FontNames =>
    font.bold ? (font.italic ? both : bold) : font.italic ? italic : regular;
  if (font.mono) return pick(FontNames.Courier, FontNames.CourierBold, FontNames.CourierOblique, FontNames.CourierBoldOblique);
  if (font.serif) return pick(FontNames.TimesRoman, FontNames.TimesRomanBold, FontNames.TimesRomanItalic, FontNames.TimesRomanBoldItalic);
  return pick(FontNames.Helvetica, FontNames.HelveticaBold, FontNames.HelveticaOblique, FontNames.HelveticaBoldOblique);
}
