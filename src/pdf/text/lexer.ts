/**
 * Reads the drawing instructions of a page ("content stream") one operator at
 * a time, with the exact byte range of each. The text editor changes a page by
 * replacing the bytes of a few operators; everything else is copied verbatim,
 * so a page never changes in places the user did not touch.
 *
 * Damaged input follows PDF.js (and Adobe Reader) where they are lenient,
 * because the page has to mean the same here as it does on screen.
 */

/** A string operand: raw bytes, not text. Fonts decide what the bytes mean. */
export class StringToken {
  constructor(
    readonly bytes: Uint8Array,
    readonly hex: boolean,
  ) {}
}

export class NameToken {
  constructor(readonly name: string) {}
}

export class DictToken {
  constructor(readonly entries: Map<string, Operand>) {}
}

export type Operand = number | boolean | null | StringToken | NameToken | DictToken | Operand[];

export interface ContentOp {
  op: string;
  args: Operand[];
  /** Byte range from the first operand to the end of the operator. */
  start: number;
  end: number;
  /** Inline images only: the range of the image data. */
  data?: { start: number; end: number };
}

/** Number of operands of every operator; -1 for a variable number. */
export const OPERAND_COUNT: Readonly<Record<string, number>> = {
  // Graphics state
  w: 1, J: 1, j: 1, M: 1, d: 2, ri: 1, i: 1, gs: 1, q: 0, Q: 0, cm: 6,
  // Paths
  m: 2, l: 2, c: 6, v: 4, y: 4, h: 0, re: 4, S: 0, s: 0, f: 0, F: 0, 'f*': 0, B: 0, 'B*': 0, b: 0, 'b*': 0, n: 0, W: 0, 'W*': 0,
  // Text
  BT: 0, ET: 0, Tc: 1, Tw: 1, Tz: 1, TL: 1, Tf: 2, Tr: 1, Ts: 1, Td: 2, TD: 2, Tm: 6, 'T*': 0, Tj: 1, TJ: 1, "'": 1, '"': 3,
  // Type 3 glyphs
  d0: 2, d1: 6,
  // Colour
  CS: 1, cs: 1, SC: -1, SCN: -1, sc: -1, scn: -1, G: 1, g: 1, RG: 3, rg: 3, K: 4, k: 4,
  // Shading, images, marked content
  sh: 1, BI: 0, ID: 0, EI: 1, Do: 1, MP: 1, DP: 2, BMC: 1, BDC: 2, EMC: 0, BX: 0, EX: 0,
};

/** Beginnings of longer keywords, so that "BMC" is not split after "B". */
const PARTIAL_KEYWORDS = new Set(['BM', 'BD', 'true', 'fa', 'fal', 'fals', 'false', 'nu', 'nul', 'null']);

const isKnown = (word: string): boolean => Object.hasOwn(OPERAND_COUNT, word) || PARTIAL_KEYWORDS.has(word);

const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;

export const isWhiteSpace = (c: number): boolean => c === SPACE || c === LF || c === CR || c === 0x09 || c === 0x0c || c === 0x00;

/** ( ) < > [ ] { } / % */
const isDelimiter = (c: number): boolean =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;

function hexValue(c: number): number {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}

/** Returned by `readOperand` when the next token is not an operand. */
const NOT_AN_OPERAND = Symbol('not an operand');

export class ContentReader {
  private pos: number;

  constructor(
    private readonly bytes: Uint8Array,
    start = 0,
    private readonly limit = bytes.length,
  ) {
    this.pos = start;
  }

  /** The next known operator, or null at the end of the stream. */
  next(): ContentOp | null {
    let args: Operand[] = [];
    let start = -1;
    for (;;) {
      this.skipWhiteSpace();
      if (this.pos >= this.limit) return null;
      const tokenStart = this.pos;
      const operand = this.readOperand();
      if (operand !== NOT_AN_OPERAND) {
        if (start < 0) start = tokenStart;
        args.push(operand);
        continue;
      }
      const word = this.readKeyword();
      if (word === '') {
        this.pos++; // stray bracket
        continue;
      }
      if (word === 'true' || word === 'false' || word === 'null') {
        if (start < 0) start = tokenStart;
        args.push(word === 'null' ? null : word === 'true');
        continue;
      }
      if (!Object.hasOwn(OPERAND_COUNT, word)) continue; // unknown: ignored, operands stay
      if (start < 0) start = tokenStart;
      if (word === 'BI') return this.readInlineImage(start);
      if (word === 'ID' || word === 'EI') {
        args = [];
        start = -1;
        continue;
      }
      return { op: word, args, start, end: this.pos };
    }
  }

  private skipWhiteSpace(): void {
    while (this.pos < this.limit) {
      const c = this.bytes[this.pos]!;
      if (c === 0x25) {
        while (this.pos < this.limit && this.bytes[this.pos] !== LF && this.bytes[this.pos] !== CR) this.pos++;
      } else if (isWhiteSpace(c)) {
        this.pos++;
      } else {
        return;
      }
    }
  }

  private readOperand(): Operand | typeof NOT_AN_OPERAND {
    const c = this.bytes[this.pos]!;
    if (isDigit(c) || c === 0x2d || c === 0x2b || c === 0x2e) return this.readNumber();
    if (c === 0x2f) return this.readName();
    if (c === 0x28) return this.readLiteralString();
    if (c === 0x5b) return this.readArray();
    if (c === 0x3c) return this.bytes[this.pos + 1] === 0x3c ? this.readDict() : this.readHexString();
    return NOT_AN_OPERAND;
  }

  private readNumber(): number {
    const { bytes, limit } = this;
    let sign = 1;
    let c = bytes[this.pos]!;
    if (c === 0x2d) {
      sign = -1;
      this.pos++;
      if (bytes[this.pos] === 0x2d) this.pos++; // "--5" reads as -5
    } else if (c === 0x2b) {
      this.pos++;
    }
    while (this.pos < limit && (bytes[this.pos] === LF || bytes[this.pos] === CR)) this.pos++;
    let divisor = 0;
    if (this.pos < limit && bytes[this.pos] === 0x2e) {
      divisor = 10;
      this.pos++;
    }
    if (this.pos >= limit || !isDigit(bytes[this.pos]!)) return 0;
    let value = bytes[this.pos++]! - 0x30;
    let exponent = 0;
    let exponentSign = 1;
    let inExponent = false;
    for (; this.pos < limit; this.pos++) {
      c = bytes[this.pos]!;
      if (isDigit(c)) {
        if (inExponent) exponent = exponent * 10 + (c - 0x30);
        else {
          if (divisor) divisor *= 10;
          value = value * 10 + (c - 0x30);
        }
      } else if (c === 0x2e) {
        if (divisor || inExponent) break;
        divisor = 1;
      } else if (c === 0x2d) {
        continue; // a minus sign inside a number is ignored
      } else if ((c === 0x45 || c === 0x65) && !inExponent) {
        const after = this.pos + 1 < limit ? bytes[this.pos + 1]! : -1;
        if (after === 0x2b || after === 0x2d) {
          exponentSign = after === 0x2d ? -1 : 1;
          this.pos++;
        } else if (!isDigit(after)) {
          break;
        }
        inExponent = true;
      } else {
        break;
      }
    }
    if (divisor) value /= divisor;
    if (inExponent) value *= 10 ** (exponentSign * Math.min(exponent, 40));
    return sign * value;
  }

  private readName(): NameToken {
    this.pos++; // slash
    let name = '';
    while (this.pos < this.limit) {
      const c = this.bytes[this.pos]!;
      if (isWhiteSpace(c) || isDelimiter(c)) break;
      if (c === 0x23 && this.pos + 2 < this.limit) {
        const high = hexValue(this.bytes[this.pos + 1]!);
        const low = hexValue(this.bytes[this.pos + 2]!);
        if (high >= 0 && low >= 0) {
          name += String.fromCharCode(high * 16 + low);
          this.pos += 3;
          continue;
        }
      }
      name += String.fromCharCode(c);
      this.pos++;
    }
    return new NameToken(name);
  }

  private readLiteralString(): StringToken {
    const { bytes, limit } = this;
    const out: number[] = [];
    let depth = 1;
    this.pos++;
    while (this.pos < limit) {
      const c = bytes[this.pos++]!;
      if (c === 0x28) {
        depth++;
        out.push(c);
      } else if (c === 0x29) {
        if (--depth === 0) break;
        out.push(c);
      } else if (c === CR) {
        if (bytes[this.pos] === LF) this.pos++;
        out.push(LF);
      } else if (c === 0x5c) {
        if (this.pos >= limit) break;
        const e = bytes[this.pos++]!;
        if (e >= 0x30 && e <= 0x37) {
          let value = e - 0x30;
          for (let i = 0; i < 2 && this.pos < limit; i++) {
            const d = bytes[this.pos]!;
            if (d < 0x30 || d > 0x37) break;
            value = value * 8 + (d - 0x30);
            this.pos++;
          }
          out.push(value & 0xff);
        } else if (e === 0x6e) out.push(LF);
        else if (e === 0x72) out.push(CR);
        else if (e === 0x74) out.push(0x09);
        else if (e === 0x62) out.push(0x08);
        else if (e === 0x66) out.push(0x0c);
        else if (e === CR) {
          if (bytes[this.pos] === LF) this.pos++; // continued on the next line
        } else if (e !== LF) out.push(e);
      } else {
        out.push(c);
      }
    }
    return new StringToken(Uint8Array.from(out), false);
  }

  private readHexString(): StringToken {
    const out: number[] = [];
    let high = -1;
    this.pos++;
    while (this.pos < this.limit) {
      const c = this.bytes[this.pos++]!;
      if (c === 0x3e) break;
      const value = hexValue(c);
      if (value < 0) continue;
      if (high < 0) high = value;
      else {
        out.push(high * 16 + value);
        high = -1;
      }
    }
    if (high >= 0) out.push(high * 16);
    return new StringToken(Uint8Array.from(out), true);
  }

  private readArray(): Operand[] {
    const items: Operand[] = [];
    this.pos++;
    for (;;) {
      this.skipWhiteSpace();
      if (this.pos >= this.limit) return items;
      if (this.bytes[this.pos] === 0x5d) {
        this.pos++;
        return items;
      }
      const item = this.readOperand();
      if (item !== NOT_AN_OPERAND) {
        items.push(item);
        continue;
      }
      const word = this.readKeyword();
      if (word === 'true' || word === 'false' || word === 'null') items.push(word === 'null' ? null : word === 'true');
      else if (word === '') this.pos++;
      // Any other word, even an operator, is ignored.
    }
  }

  private readDict(): DictToken {
    const entries = new Map<string, Operand>();
    this.pos += 2;
    for (;;) {
      this.skipWhiteSpace();
      if (this.pos >= this.limit) return new DictToken(entries);
      if (this.bytes[this.pos] === 0x3e) {
        this.pos += this.bytes[this.pos + 1] === 0x3e ? 2 : 1;
        return new DictToken(entries);
      }
      if (this.bytes[this.pos] !== 0x2f) {
        // Not a key: skip one token.
        if (this.readOperand() === NOT_AN_OPERAND && this.readKeyword() === '') this.pos++;
        continue;
      }
      const key = this.readName().name;
      const value = this.readDictValue();
      if (value !== undefined) entries.set(key, value);
    }
  }

  private readDictValue(): Operand | undefined {
    this.skipWhiteSpace();
    if (this.pos >= this.limit) return undefined;
    const value = this.readOperand();
    if (value !== NOT_AN_OPERAND) return value;
    const mark = this.pos;
    const word = this.readKeyword();
    if (word === 'true' || word === 'false') return word === 'true';
    if (word === 'null') return null;
    this.pos = mark;
    return undefined;
  }

  /** Reads letters up to a delimiter, or to the end of a complete operator ("qBT" is two). */
  private readKeyword(): string {
    let word = '';
    let known = false;
    while (this.pos < this.limit) {
      const c = this.bytes[this.pos]!;
      if (isWhiteSpace(c) || isDelimiter(c)) break;
      const longer = word + String.fromCharCode(c);
      if (known && !isKnown(longer)) break;
      word = longer;
      known = isKnown(word);
      this.pos++;
      if (word.length > 128) break;
    }
    return word;
  }

  private readInlineImage(start: number): ContentOp {
    const entries = new Map<string, Operand>();
    for (;;) {
      this.skipWhiteSpace();
      if (this.pos >= this.limit) break;
      if (this.bytes[this.pos] === 0x2f) {
        const key = this.readName().name;
        const value = this.readDictValue();
        if (value !== undefined) entries.set(key, value);
        continue;
      }
      const mark = this.pos;
      if (this.readKeyword() === 'ID') break;
      if (this.pos === mark) this.pos++;
    }
    if (this.pos < this.limit) this.pos++; // the single white space after ID
    const dataStart = Math.min(this.pos, this.limit);
    const { dataEnd, end } = this.findImageEnd(entries, dataStart);
    this.pos = end;
    return { op: 'BI', args: [new DictToken(entries)], start, end, data: { start: dataStart, end: dataEnd } };
  }

  private findImageEnd(entries: Map<string, Operand>, dataStart: number): { dataEnd: number; end: number } {
    const { bytes, limit } = this;
    const size = rawImageSize(entries);
    if (size !== undefined) {
      // Uncompressed: the length is known, so "EI" inside the data cannot mislead.
      let p = dataStart + size;
      while (p < limit && isWhiteSpace(bytes[p]!) && p < dataStart + size + 3) p++;
      if (bytes[p] === 0x45 && bytes[p + 1] === 0x49 && (p + 2 >= limit || isWhiteSpace(bytes[p + 2]!))) {
        return { dataEnd: dataStart + size, end: p + 2 };
      }
    }
    let last = -1;
    for (let p = dataStart; p + 1 < limit; p++) {
      if (bytes[p] !== 0x45 || bytes[p + 1] !== 0x49) continue;
      if (p + 2 < limit && !isWhiteSpace(bytes[p + 2]!)) continue;
      last = p;
      if (this.looksLikeContent(p + 2)) break;
      last = -1;
    }
    if (last < 0) return { dataEnd: limit, end: limit };
    const dataEnd = last > dataStart && isWhiteSpace(bytes[last - 1]!) ? last - 1 : last;
    return { dataEnd, end: last + 2 };
  }

  /** Whether the bytes after a possible "EI" read as drawing instructions rather than image data. */
  private looksLikeContent(from: number): boolean {
    const { bytes, limit } = this;
    for (let i = from; i < Math.min(limit, from + 15); i++) {
      const c = bytes[i]!;
      if (c === 0 && bytes[i + 1] !== 0) continue;
      if (c !== LF && c !== CR && c !== 0x09 && (c < SPACE || c > 0x7f)) return false;
    }
    const probe = new ContentReader(bytes, from, Math.min(limit, from + 400));
    probe.skipWhiteSpace();
    if (probe.pos >= limit) return true;
    let operands = 0;
    for (let i = 0; i < 40; i++) {
      probe.skipWhiteSpace();
      if (probe.pos >= probe.limit) return probe.limit < limit ? operands > 0 : operands === 0;
      if (probe.readOperand() !== NOT_AN_OPERAND) {
        operands++;
        continue;
      }
      const word = probe.readKeyword();
      const expected = Object.hasOwn(OPERAND_COUNT, word) ? OPERAND_COUNT[word]! : undefined;
      return expected !== undefined && (expected < 0 || expected === operands);
    }
    return false;
  }
}

const COMPONENTS: Record<string, number> = { G: 1, DeviceGray: 1, CalGray: 1, RGB: 3, DeviceRGB: 3, CalRGB: 3, CMYK: 4, DeviceCMYK: 4, I: 1, Indexed: 1 };

/** Byte length of an uncompressed inline image, or undefined when it cannot be known. */
function rawImageSize(entries: Map<string, Operand>): number | undefined {
  const get = (short: string, long: string): Operand | undefined => entries.get(short) ?? entries.get(long);
  const filter = get('F', 'Filter');
  if (filter !== undefined && filter !== null && !(Array.isArray(filter) && filter.length === 0)) return undefined;
  const width = get('W', 'Width');
  const height = get('H', 'Height');
  if (typeof width !== 'number' || typeof height !== 'number') return undefined;
  let components = 1;
  let bits = 1;
  if (get('IM', 'ImageMask') !== true) {
    const space = get('CS', 'ColorSpace');
    const name = Array.isArray(space) ? space[0] : space;
    const count = name instanceof NameToken ? COMPONENTS[name.name] : undefined;
    if (count === undefined) return undefined;
    components = count;
    const bpc = get('BPC', 'BitsPerComponent');
    bits = typeof bpc === 'number' ? bpc : 8;
  }
  return Math.ceil((width * components * bits) / 8) * height;
}
