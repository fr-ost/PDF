/**
 * Corrections for the PDF library, applied once when the engines load.
 *
 * 1. Strings in encrypted files: the parser decrypts a literal string and then
 *    treats the result as still escaped, so brackets, backslashes and most
 *    UTF-16 text come out wrong. They are kept as hex strings instead.
 * 2. Streams whose /Length is written after them: the parser searches for the
 *    word "endstream" and drops a line break before it, which may be the last
 *    byte of the data. The length is looked up instead.
 * 3. Dictionaries with stray tokens ("/BaseFont /Arial,Unicode MS"): viewers
 *    skip the token, the parser gives up on the whole object.
 * 4. Cross-reference entries: appending one searched all earlier ones.
 * 5. Pages that share lists: many writers keep one list of fonts and pictures
 *    for all pages, and each page that something was added to got a copy of it.
 *    Some also share the list of instructions, and what was added to one page
 *    showed up in all of them.
 * 6. JPEG files with padding between their parts were refused.
 * 7. Pages with a list of the wrong kind, such as a number where the fonts
 *    belong: viewers go on without it, the library refused to draw on them.
 * 8. Files without their last bytes, as after an interrupted download: all
 *    pages are there, but the library insisted on a complete ending. It also
 *    insisted on a version number in the first line.
 * 9. Encryption with crypt filters and a key of less than 128 bits: Acrobat
 *    fills the key up with zeros, the library took it as it is.
 */
import { JpegEmbedder, PDFArray, PDFCrossRefStream, PDFDict, PDFHeader, PDFHexString, PDFName, PDFNull, PDFObjectParser, PDFPageLeaf, PDFParser, PDFRef, PDFStream, type PDFContext, type PDFObject, type PDFString } from '@cantoo/pdf-lib';
import { stripJpegPadding } from './imageFormats';

interface Bytes {
  bytes: Uint8Array;
  moveTo(offset: number): void;
  next(): number;
  assertNext(byte: number): number;
  peek(): number;
  peekAhead(steps: number): number;
  offset(): number;
  done(): boolean;
}
interface Parser {
  bytes: Bytes;
  cryptoFactory?: unknown;
  parseString(ref?: PDFRef): PDFString | PDFHexString;
  parseName(): PDFName;
  parseObject(ref?: PDFRef): PDFObject;
  parseDict(ref?: PDFRef): PDFObject;
  skipWhitespaceAndComments(): void;
  findEndOfStreamFallback(start: { offset: number }): number;
}
const parser = PDFObjectParser.prototype as unknown as Parser;

const parseString = parser.parseString;
parser.parseString = function (this: Parser, ref) {
  const value = parseString.call(this, ref) as PDFString;
  return this.cryptoFactory && ref ? PDFHexString.fromBytes(Uint8Array.from(value.asString(), (c) => c.charCodeAt(0))) : value;
};

const latin1 = (bytes: Uint8Array): string => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
};

/** Objects that are a plain number, by "number generation" (all definitions in the file). */
const numbersIn = new WeakMap<Uint8Array, Map<string, number[]>>();
function numberObjects(bytes: Uint8Array): Map<string, number[]> {
  let found = numbersIn.get(bytes);
  if (!found) {
    found = new Map();
    // Chunks overlap, so that no object is cut in two.
    for (let at = 0; at < bytes.length; at += 1 << 20) {
      for (const m of latin1(bytes.subarray(at, at + (1 << 20) + 64)).matchAll(/(?<!\d)(\d{1,10})\s+(\d{1,5})\s+obj\s+(\d{1,10})\s+endobj/g)) {
        const key = `${m[1]} ${m[2]}`;
        found.set(key, [...(found.get(key) ?? []), Number(m[3])]);
      }
    }
    numbersIn.set(bytes, found);
  }
  return found;
}
const ENDSTREAM = 'endstream';

const findEnd = parser.findEndOfStreamFallback;
parser.findEndOfStreamFallback = function (this: Parser, start) {
  const { bytes } = this.bytes;
  const from = this.bytes.offset();
  const length = /\/Length\s+(\d+)\s+(\d+)\s+R/.exec(latin1(bytes.subarray(start.offset, from)));
  for (const n of length ? (numberObjects(bytes).get(`${length[1]} ${length[2]}`) ?? []) : []) {
    const after = /^\s*endstream/.exec(latin1(bytes.subarray(from + n, from + n + ENDSTREAM.length + 8)));
    if (!after) continue;
    this.bytes.moveTo(from + n + after[0].length);
    return from + n;
  }
  return findEnd.call(this, start);
};

const [LESS, GREATER, SLASH] = [0x3c, 0x3e, 0x2f];
/** Failures that reading an outer dictionary again would only repeat. */
const hopeless = new WeakSet<object>();
const parseDict = parser.parseDict;
parser.parseDict = function (this: Parser, ref) {
  const start = this.bytes.offset();
  try {
    return parseDict.call(this, ref);
  } catch (err) {
    if (hopeless.has(err as object)) throw err;
    // Read it again, leaving out what is not a "/Key value" pair.
    const clean = tolerantDict(this, start, ref);
    if (clean) return clean;
    hopeless.add(err as object);
    throw err;
  }
};

function tolerantDict(self: Parser, start: number, ref: PDFRef | undefined): PDFObject | undefined {
  const { bytes } = self;
  const word = (): string => latin1(bytes.bytes.subarray(bytes.offset(), bytes.offset() + 9));
  bytes.moveTo(start);
  bytes.assertNext(LESS);
  bytes.assertNext(LESS);
  self.skipWhitespaceAndComments();
  const entries: [PDFName, PDFObject][] = [];
  while (!(bytes.peek() === GREATER && bytes.peekAhead(1) === GREATER)) {
    if (bytes.done() || /^(endobj|stream|endstream)/.test(word())) return undefined; // never closed
    if (bytes.peek() !== SLASH) {
      bytes.next();
    } else {
      const key = self.parseName();
      self.skipWhitespaceAndComments();
      const at = bytes.offset();
      try {
        entries.push([key, self.parseObject(ref)]);
      } catch (err) {
        if (hopeless.has(err as object)) return undefined;
        entries.push([key, PDFNull]);
        bytes.moveTo(at);
        while (!bytes.done() && bytes.peek() !== SLASH && bytes.peek() !== GREATER) bytes.next();
      }
    }
    self.skipWhitespaceAndComments();
  }
  // Let the original build the right kind of dictionary, then add the entries.
  const end = bytes.offset() + 2;
  const type = entries.findLast(([k]) => k === PDFName.of('Type'))?.[1];
  const shell = PDFObjectParser.forBytes(new TextEncoder().encode(`<< ${type instanceof PDFName ? `/Type ${type.toString()}` : ''} >>`), (self as unknown as { context: never }).context) as unknown as Parser;
  const dict = parseDict.call(shell) as unknown as { set(k: PDFName, v: PDFObject): void } & PDFObject;
  for (const [k, v] of entries) dict.set(k, v);
  bytes.moveTo(end);
  return dict;
}

interface FileParser extends Parser {
  context: PDFContext;
  cryptoFactory?: { algorithm: number; encryptionKey: Uint8Array };
  parseDocument(): Promise<PDFContext>;
  parseHeader(): PDFHeader;
  maybeParseTrailer(): unknown;
  maybeParseTrailerDict(): void;
  maybeRecoverRoot(): void;
}
const fileParser = PDFParser.prototype as unknown as FileParser;

const FULL_KEY = 16;
const parseDocument = fileParser.parseDocument;
fileParser.parseDocument = function (this: FileParser) {
  const { cryptoFactory: cipher } = this;
  if (cipher?.algorithm === 4 && cipher.encryptionKey.length < FULL_KEY) {
    const key = new Uint8Array(FULL_KEY);
    key.set(cipher.encryptionKey);
    cipher.encryptionKey = key;
  }
  return parseDocument.call(this);
};

const parseHeader = fileParser.parseHeader;
fileParser.parseHeader = function (this: FileParser) {
  try {
    return parseHeader.call(this);
  } catch (err) {
    if (this.bytes.done()) throw err; // there is no such line
    return PDFHeader.forVersion(1, 7);
  }
};

const parseTrailer = fileParser.maybeParseTrailer;
fileParser.maybeParseTrailer = function (this: FileParser) {
  this.skipWhitespaceAndComments();
  const start = this.bytes.offset();
  try {
    return parseTrailer.call(this);
  } catch {
    // The number is missing. It only says where the table of objects is, which nobody needs here.
    this.bytes.moveTo(start + 'startxref'.length);
    return undefined;
  }
};

/** Files whose trailer is missing or broken, so that it does not say whether they are encrypted. */
const endless = new WeakSet<PDFContext>();

const parseTrailerDict = fileParser.maybeParseTrailerDict;
fileParser.maybeParseTrailerDict = function (this: FileParser) {
  this.skipWhitespaceAndComments();
  const start = this.bytes.offset();
  try {
    parseTrailerDict.call(this);
  } catch {
    const text = latin1(this.bytes.bytes.subarray(start, start + 4096));
    for (const [, key, number, generation] of text.matchAll(/\/(Root|Info|Encrypt)\s+(\d+)\s+(\d+)\s+R/g)) {
      this.context.trailerInfo[key as 'Root' | 'Info' | 'Encrypt'] = PDFRef.of(Number(number), Number(generation));
    }
    endless.add(this.context);
    this.bytes.moveTo(start + 'trailer'.length);
  }
};

const recoverRoot = fileParser.maybeRecoverRoot;
fileParser.maybeRecoverRoot = function (this: FileParser) {
  const { trailerInfo } = this.context;
  if (!trailerInfo.Encrypt && (endless.has(this.context) || !trailerInfo.Root)) {
    // Its content would be unreadable if an encrypted file were taken for an ordinary one.
    trailerInfo.Encrypt = this.context.enumerateIndirectObjects().find(([, object]) => object instanceof PDFDict && ENCRYPTION.every((key) => object.has(key)))?.[0];
  }
  recoverRoot.call(this);
};
const ENCRYPTION = ['Filter', 'V', 'R', 'O', 'U', 'P'].map((key) => PDFName.of(key));

interface Entry {
  ref: PDFRef;
}
const xref = PDFCrossRefStream.prototype as unknown as { entries: Entry[]; appendEntry(entry: Entry): void };
const appendEntry = xref.appendEntry;
xref.appendEntry = function (this: typeof xref, entry) {
  const last = this.entries[this.entries.length - 1];
  if (!last || last.ref.objectNumber <= entry.ref.objectNumber) this.entries.push(entry);
  else appendEntry.call(this, entry);
};

interface Leaf {
  normalized: boolean;
  normalize(): void;
}
const [CONTENTS, ANNOTS, RESOURCES] = ['Contents', 'Annots', 'Resources'].map((key) => PDFName.of(key)) as [PDFName, PDFName, PDFName];
const leaf = PDFPageLeaf.prototype as unknown as Leaf;
const normalize = leaf.normalize;
leaf.normalize = function (this: Leaf) {
  if (this.normalized) return;
  const page = this as unknown as PDFPageLeaf;
  const contents = page.lookup(CONTENTS);
  if (contents instanceof PDFArray) page.set(CONTENTS, contents.clone());
  else if (!(contents instanceof PDFStream)) page.delete(CONTENTS);
  const annots = page.lookup(ANNOTS);
  if (annots instanceof PDFArray) page.set(ANNOTS, annots.clone());
  else page.delete(ANNOTS);
  if (!(page.context.lookup(page.getInheritableAttribute(RESOURCES)) instanceof PDFDict)) page.set(RESOURCES, page.context.obj({}));
  const own = page.get(RESOURCES);
  const resources = page.Resources()!;
  for (const key of ['Font', 'XObject', 'ExtGState'].map((kind) => PDFName.of(kind))) if (!(resources.lookup(key) instanceof PDFDict)) resources.delete(key);
  const entries = resources.entries();
  normalize.call(this);
  // Only names that are new to a list are added to it, so shared lists can stay where they are.
  for (const [key, value] of entries) {
    if (value instanceof PDFRef && page.context.lookup(value) === resources.get(key)) resources.set(key, value);
  }
  if (own) page.set(RESOURCES, own);
  else page.delete(RESOURCES);
};

const readJpeg = JpegEmbedder.for;
JpegEmbedder.for = (bytes) => readJpeg(stripJpegPadding(bytes));
