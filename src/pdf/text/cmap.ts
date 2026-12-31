/**
 * Character maps (CMaps). They cut the bytes of a string into character codes
 * and map each code to a glyph number (CID) or to Unicode text.
 *
 * Handles the maps embedded in files and the predefined ones for Chinese,
 * Japanese and Korean, which ship with PDF.js in a packed form. The unpacking
 * follows PDF.js' BinaryCMapReader (Apache-2.0).
 */
import { rawText } from './pdfObjects';

/** Fetches a predefined map in PDF.js' packed format. */
export type CMapLoader = (name: string) => Promise<Uint8Array>;

/** Upper bound for the entries one map may define, repeated ones included, against hostile files. */
const MAX_ENTRIES = 400_000;

export class CMap {
  /** Pairs of lowest and highest code, by code length in bytes (1 to 4). */
  private readonly codespaces: number[][] = [[], [], [], []];
  private readonly cids = new Map<number, number>();
  /** Code to text, for ToUnicode maps. */
  readonly text = new Map<number, string>();
  vertical = false;
  private entries = 0;

  /** Identity maps use the code itself as the CID. */
  constructor(readonly identity = false) {}

  addCodespace(size: number, low: number, high: number): void {
    this.codespaces[size - 1]?.push(low, high);
  }

  get hasCodespaces(): boolean {
    return this.codespaces.some((ranges) => ranges.length > 0);
  }

  addCidRange(low: number, high: number, cid: number): void {
    for (let code = low; code <= high && this.entries < MAX_ENTRIES; code++, this.entries++) this.cids.set(code, cid + code - low);
  }

  addText(code: number, text: string): void {
    if (this.entries++ < MAX_ENTRIES) this.text.set(code, text);
  }

  get isFull(): boolean {
    return this.entries >= MAX_ENTRIES;
  }

  /** Takes over everything another map defines ("usecmap"). */
  extend(parent: CMap): void {
    parent.codespaces.forEach((ranges, i) => this.codespaces[i]!.unshift(...ranges));
    for (const [code, cid] of parent.cids) if (!this.cids.has(code)) this.cids.set(code, cid);
    for (const [code, text] of parent.text) if (!this.text.has(code)) this.text.set(code, text);
  }

  /** The next character code in a string. Always consumes at least one byte. */
  read(bytes: Uint8Array, offset: number): { code: number; length: number } {
    let code = 0;
    for (let size = 1; size <= 4 && offset + size <= bytes.length; size++) {
      code = ((code << 8) | bytes[offset + size - 1]!) >>> 0;
      const ranges = this.codespaces[size - 1]!;
      for (let i = 0; i < ranges.length; i += 2) {
        if (code >= ranges[i]! && code <= ranges[i + 1]!) return { code, length: size };
      }
    }
    return { code: 0, length: 1 };
  }

  cid(code: number): number | undefined {
    return this.identity ? code : this.cids.get(code);
  }

  /** Every code with a glyph, smallest first within each length. */
  *codes(): Iterable<{ code: number; length: number; cid: number }> {
    for (const [code, cid] of this.cids) yield { code, cid, length: this.lengthOf(code) };
  }

  /** Number of bytes a code is written with. */
  lengthOf(code: number): number {
    for (let size = 1; size <= 4; size++) {
      const ranges = this.codespaces[size - 1]!;
      for (let i = 0; i < ranges.length; i += 2) if (code >= ranges[i]! && code <= ranges[i + 1]!) return size;
    }
    return code > 0xffff ? 4 : code > 0xff ? 2 : 1;
  }
}

function identityCMap(vertical: boolean): CMap {
  const map = new CMap(true);
  map.vertical = vertical;
  map.addCodespace(2, 0, 0xffff);
  return map;
}

const predefined = new Map<string, Promise<CMap | undefined>>();

/** One of the maps a file can refer to by name; undefined when there is no such map. */
export function loadPredefinedCMap(name: string, load: CMapLoader): Promise<CMap | undefined> {
  if (name === 'Identity-H' || name === 'Identity-V') return Promise.resolve(identityCMap(name === 'Identity-V'));
  if (!/^[A-Za-z0-9-]{1,40}$/.test(name)) return Promise.resolve(undefined);
  let pending = predefined.get(name);
  if (!pending) {
    pending = load(name)
      .then((data) => unpack(data, load))
      .catch(() => {
        predefined.delete(name);
        return undefined;
      });
    predefined.set(name, pending);
  }
  return pending;
}

// --- Maps embedded in a file -------------------------------------------------

type Token = { hex: Uint8Array } | { name: string } | { word: string } | number | '[' | ']';

function* tokenize(bytes: Uint8Array): Iterable<Token> {
  const source = rawText(bytes);
  const pattern = /%[^\r\n]*|<<|>>|<([^>]*)>|\/([^\s<>[\](){}/%]*)|\((?:\\.|[^\\)])*\)|([[\]])|([^\s<>[\](){}/%]+)/gs;
  for (const match of source.matchAll(pattern)) {
    if (match[1] !== undefined) yield { hex: hexBytes(match[1]) };
    else if (match[2] !== undefined) yield { name: match[2] };
    else if (match[3] !== undefined) yield match[3] as '[' | ']';
    else if (match[4] !== undefined) yield /^[-+]?\d+(\.\d*)?$/.test(match[4]) ? Number(match[4]) : { word: match[4] };
  }
}

function hexBytes(text: string): Uint8Array {
  let digits = text.replace(/[^0-9a-f]/gi, '');
  if (digits.length % 2) digits = `0${digits}`;
  const out = new Uint8Array(digits.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const toInt = (bytes: Uint8Array): number => bytes.reduce((n, b) => (n * 256 + b) >>> 0, 0);

/** UTF-16BE, where a single leftover byte is a character that lost its zero byte. */
function utf16(bytes: Uint8Array): string {
  let text = '';
  const odd = bytes.length % 2;
  if (odd) text += String.fromCharCode(bytes[0]!);
  for (let i = odd; i + 1 < bytes.length; i += 2) text += String.fromCharCode(bytes[i]! * 256 + bytes[i + 1]!);
  return text;
}

const isHex = (token: Token | undefined): token is { hex: Uint8Array } => typeof token === 'object' && 'hex' in token;

export async function parseCMap(bytes: Uint8Array, load: CMapLoader): Promise<CMap> {
  const map = new CMap();
  let previous: Token | undefined;
  let beforePrevious: Token | undefined;
  let section = '';
  let row: Token[] = [];
  let list: string[] | undefined;
  let parent: string | undefined;

  const finishRow = (width: number, accept: (row: Token[]) => void): void => {
    if (row.length === width) {
      accept(row);
      row = [];
    }
  };

  for (const token of tokenize(bytes)) {
    if (typeof token === 'object' && 'word' in token) {
      const { word } = token;
      if (/^begin(codespacerange|bfchar|bfrange|cidchar|cidrange)$/.test(word)) section = word.slice(5);
      else if (word.startsWith('end')) section = '';
      else if (word === 'usecmap' && typeof previous === 'object' && 'name' in previous) parent = previous.name;
      else if (word === 'def' && typeof previous === 'number' && typeof beforePrevious === 'object' && 'name' in beforePrevious && beforePrevious.name === 'WMode') {
        map.vertical = previous === 1;
      }
      row = [];
      list = undefined;
    } else if (section === 'bfrange' && token === '[') {
      list = [];
    } else if (section === 'bfrange' && token === ']' && list) {
      const [low, high] = row;
      if (isHex(low) && isHex(high)) {
        const first = toInt(low.hex);
        list.slice(0, toInt(high.hex) - first + 1).forEach((text, i) => map.addText(first + i, text));
      }
      row = [];
      list = undefined;
    } else if (list) {
      if (isHex(token)) list.push(utf16(token.hex));
    } else if (section) {
      row.push(token);
      if (section === 'codespacerange') {
        finishRow(2, ([low, high]) => {
          if (isHex(low) && isHex(high)) map.addCodespace(high.hex.length, toInt(low.hex), toInt(high.hex));
        });
      } else if (section === 'bfchar') {
        finishRow(2, ([code, text]) => {
          if (isHex(code) && isHex(text)) map.addText(toInt(code.hex), utf16(text.hex));
        });
      } else if (section === 'bfrange') {
        finishRow(3, ([low, high, text]) => {
          if (isHex(low) && isHex(high) && isHex(text)) addTextRange(map, toInt(low.hex), toInt(high.hex), utf16(text.hex));
        });
      } else if (section === 'cidchar') {
        finishRow(2, ([code, cid]) => {
          if (isHex(code) && typeof cid === 'number') map.addCidRange(toInt(code.hex), toInt(code.hex), cid);
        });
      } else if (section === 'cidrange') {
        finishRow(3, ([low, high, cid]) => {
          if (isHex(low) && isHex(high) && typeof cid === 'number') map.addCidRange(toInt(low.hex), toInt(high.hex), cid);
        });
      }
    }
    beforePrevious = previous;
    previous = token;
  }
  if (parent) {
    const base = await loadPredefinedCMap(parent, load);
    if (base) map.extend(base);
  }
  return map;
}

/** Consecutive codes map to consecutive characters: only the last code unit counts up. */
function addTextRange(map: CMap, low: number, high: number, first: string): void {
  if (!first) return;
  const head = first.slice(0, -1);
  const last = first.charCodeAt(first.length - 1);
  for (let code = low; code <= high && code - low <= 0xffff && !map.isFull; code++) map.addText(code, head + String.fromCharCode((last + code - low) & 0xffff));
}

// --- Predefined maps in PDF.js' packed format ----------------------------------

class PackedReader {
  private pos = 0;
  constructor(private readonly data: Uint8Array) {}

  get done(): boolean {
    return this.pos >= this.data.length;
  }

  byte(): number {
    const value = this.data[this.pos++];
    if (value === undefined) throw new Error('Unexpected end of a packed character map');
    return value;
  }

  number(): number {
    let n = 0;
    for (;;) {
      const b = this.byte();
      n = (n << 7) | (b & 0x7f);
      if (!(b & 0x80)) return n;
    }
  }

  signed(): number {
    const n = this.number();
    return n & 1 ? ~(n >>> 1) : n >>> 1;
  }

  hex(out: Uint8Array): void {
    for (let i = 0; i < out.length; i++) out[i] = this.byte();
  }

  hexNumber(out: Uint8Array): void {
    const groups: number[] = [];
    for (;;) {
      const b = this.byte();
      groups.push(b & 0x7f);
      if (!(b & 0x80)) break;
    }
    let buffer = 0;
    let bits = 0;
    for (let i = out.length - 1; i >= 0; i--) {
      while (bits < 8 && groups.length > 0) {
        buffer |= groups.pop()! << bits;
        bits += 7;
      }
      out[i] = buffer & 0xff;
      buffer >>= 8;
      bits -= 8;
    }
  }

  hexSigned(out: Uint8Array): void {
    this.hexNumber(out);
    const sign = out[out.length - 1]! & 1 ? 0xff : 0;
    let carry = 0;
    for (let i = 0; i < out.length; i++) {
      carry = ((carry & 1) << 8) | out[i]!;
      out[i] = (carry >> 1) ^ sign;
    }
  }

  string(): string {
    let text = '';
    for (let left = this.number(); left > 0; left--) text += String.fromCharCode(this.number());
    return text;
  }
}

function add(a: Uint8Array, b: Uint8Array): void {
  let carry = 0;
  for (let i = a.length - 1; i >= 0; i--) {
    carry += a[i]! + b[i]!;
    a[i] = carry & 0xff;
    carry >>= 8;
  }
}

function increment(a: Uint8Array): void {
  for (let i = a.length - 1; i >= 0; i--) {
    a[i] = (a[i]! + 1) & 0xff;
    if (a[i] !== 0) return;
  }
}

async function unpack(data: Uint8Array, load: CMapLoader): Promise<CMap> {
  const reader = new PackedReader(data);
  const map = new CMap();
  map.vertical = !!(reader.byte() & 1);
  let parent: string | undefined;

  while (!reader.done) {
    const head = reader.byte();
    const type = head >> 5;
    if (type === 7) {
      if ((head & 0x1f) === 0) reader.string();
      else if ((head & 0x1f) === 1) parent = reader.string();
      continue;
    }
    const inSequence = !!(head & 0x10);
    const size = (head & 15) + 1;
    const count = reader.number();
    const isText = type === 4 || type === 5;
    const keySize = isText ? 2 : size;
    const low = new Uint8Array(keySize);
    const high = new Uint8Array(keySize);
    const step = new Uint8Array(keySize);
    const text = new Uint8Array(size);
    const textStep = new Uint8Array(size);
    let cid = 0;

    if (type === 2 || type === 4) {
      for (let i = 0; i < count; i++) {
        if (i === 0) {
          reader.hex(low);
          if (isText) reader.hex(text);
          else cid = reader.number();
        } else {
          increment(low);
          if (!inSequence) {
            reader.hexNumber(step);
            add(low, step);
          }
          if (isText) {
            increment(text);
            reader.hexSigned(textStep);
            add(text, textStep);
          } else {
            cid += reader.signed() + 1;
          }
        }
        if (isText) map.addText(toInt(low), utf16(text));
        else map.addCidRange(toInt(low), toInt(low), cid);
      }
    } else if (type === 0 || type === 1 || type === 3 || type === 5) {
      const mayFollowOn = type === 3 || type === 5;
      for (let i = 0; i < count; i++) {
        if (i === 0) reader.hex(low);
        else {
          increment(high);
          if (mayFollowOn && inSequence) low.set(high);
          else {
            reader.hexNumber(low);
            add(low, high);
          }
        }
        reader.hexNumber(high);
        add(high, low);
        if (type === 0) map.addCodespace(size, toInt(low), toInt(high));
        else if (type === 1) reader.number(); // undefined-character ranges
        else if (type === 3) map.addCidRange(toInt(low), toInt(high), reader.number());
        else {
          reader.hex(text);
          addTextRange(map, toInt(low), toInt(high), utf16(text));
        }
      }
    } else {
      throw new Error('Unknown record in a packed character map');
    }
  }
  if (parent) {
    const base = await loadPredefinedCMap(parent, load);
    if (base) map.extend(base);
  }
  return map;
}
