/** Reads the strings in the objects of a PDF, as far as they are words for a reader. */
import { PDFArray, PDFDict, PDFHexString, PDFInvalidObject, PDFName, PDFRef, PDFStream, PDFString, type PDFContext, type PDFObject } from '@cantoo/pdf-lib';
import { asName, getName, name, streamBytes } from '../text/pdfObjects';
import { readableAddress } from '../textSearch';
import { markedStrings } from './contentScan';
import { decodeTextString, unescapeXml } from './textStrings';

/** A value and the key it is stored under. The items of a list have the key of the list. */
export type Entry = [key: string, value: PDFObject | undefined];

export interface StoredText {
  key: string;
  text: string;
}

/** What a document may contain that is not read: attached files, certificates, working copies of the program that made it, and what the library can't decode. */
export type UnreadData = 'files' | 'signatures' | 'programData' | 'unknownFormats';

/** Strings for programs: fonts and their alphabets, default styles, languages, checksums. */
const TECHNICAL = new Set(['Registry', 'Ordering', 'FontFamily', 'CharSet', 'Panose', 'DA', 'DS', 'Lang', 'CheckSum']);
/** Where a name is a word that somebody chose. All other names belong to the file format. */
const CHOSEN_NAMES = new Set(['Dest', 'D', 'V', 'DV']);
/** Texts that may be long enough for a stream of their own. */
const LONG_TEXTS = new Set(['JS', 'RC', 'RV', 'V', 'DV', 'Metadata']);
const FORMATTED_TEXTS = new Set(['RC', 'RV', 'Metadata']);
/** Dates and random numbers. */
const IDENTIFIER = /^(?:D:\d{4}|[a-z.:]*\{?[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}\}?$)/i;

export const entriesOf = (dict: PDFDict): Entry[] => dict.entries().map(([key, value]) => [key.decodeText(), value]);

export class StoredTextReader {
  readonly unread = new Set<UnreadData>();
  private readonly visited: Set<PDFObject>;

  /** Objects in `separate` are skipped wherever others refer to them. */
  constructor(
    private readonly context: PDFContext,
    separate: PDFObject[],
  ) {
    this.visited = new Set(separate);
  }

  /** The texts in some entries and in everything they refer to, except what was read before. */
  *read(entries: Entry[], skippedKey?: string): Generator<StoredText> {
    const stack = [...entries];
    for (let next = stack.pop(); next; next = stack.pop()) {
      const [key, value] = next;
      const object = this.resolve(value);
      if (!object || key === skippedKey || this.visited.has(object)) continue;
      if (object instanceof PDFName) {
        if (CHOSEN_NAMES.has(key)) yield* textsOf(key, object.asBytes());
        continue;
      }
      this.visited.add(object);
      if (object instanceof PDFInvalidObject) this.unread.add('unknownFormats');
      if (object instanceof PDFString || object instanceof PDFHexString) yield* textsOf(key, object.asBytes());
      if (object instanceof PDFStream) yield* this.readStream(key, object);
      if (object instanceof PDFDict) for (const chosen of this.chosenKeys(key, object)) yield* textsOf(key, chosen.asBytes());
      for (const entry of this.contentsOf(key, object)) stack.push(entry);
    }
  }

  /** The texts that marks in drawing instructions carry, for example to replace a picture when it is read aloud. */
  *readMarks(content: Uint8Array): Generator<StoredText> {
    for (const [key, bytes] of markedStrings(content)) yield* textsOf(key, bytes);
  }

  private *readStream(key: string, stream: PDFStream): Generator<StoredText> {
    const subtype = getName(stream.dict, 'Subtype');
    if (subtype !== 'Form' && subtype !== 'XML' && !LONG_TEXTS.has(key)) return;
    const content = streamBytes(stream);
    if (!content) this.unread.add('unknownFormats');
    else if (subtype === 'Form') yield* this.readMarks(content);
    else yield* textsOf(subtype === 'XML' ? 'Metadata' : key, content);
  }

  private contentsOf(key: string, object: PDFObject): Entry[] {
    if (object instanceof PDFArray) {
      const isColourTable = /^I(ndexed)?$/.test(asName(object.get(0)) ?? '');
      return isColourTable ? [] : object.asArray().map((item) => [key, item]);
    }
    const dict = object instanceof PDFStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) return [];
    if (dict.has(name('OutputConditionIdentifier'))) return []; // describes how to print colours
    if (dict.has(name('EF'))) this.unread.add('files');
    if (dict.has(name('PieceInfo'))) this.unread.add('programData');
    if (!dict.has(name('ByteRange'))) return entriesOf(dict);
    this.unread.add('signatures');
    return entriesOf(dict).filter(([entry]) => entry !== 'Contents');
  }

  /** Words that are keys: the names of link targets in old files, and the choices of a button. */
  private chosenKeys(key: string, dict: PDFDict): PDFName[] {
    if (key === 'Dests' && !dict.has(name('Names')) && !dict.has(name('Kids'))) return dict.keys();
    const choices = key === 'AP' ? dict.values().map((states) => this.resolve(states)) : [];
    return choices.flatMap((states) => (states instanceof PDFDict ? states.keys() : []));
  }

  private resolve(value: PDFObject | undefined): PDFObject | undefined {
    return value instanceof PDFRef ? this.context.lookup(value) : value;
  }
}

function textsOf(key: string, bytes: Uint8Array): StoredText[] {
  if (TECHNICAL.has(key)) return [];
  const texts = FORMATTED_TEXTS.has(key) ? readings(bytes).flatMap(withoutTags) : readings(bytes);
  return texts.filter((text) => !IDENTIFIER.test(text)).map((text) => ({ key, text }));
}

/** All that a string can mean: many writers forget to mark UTF-8, and addresses use codes for some characters. */
function readings(bytes: Uint8Array): string[] {
  const texts = [decodeTextString(bytes)];
  try {
    texts.push(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Not UTF-8.
  }
  return [...new Set(texts.flatMap((text) => [text, readableAddress(text)]))];
}

/** Formatted text as it reads, and the values that are inside its tags. */
function withoutTags(markup: string): string[] {
  const attributes = Array.from(markup.matchAll(/\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g), ([, key, double, single]) => (/^(?:xmlns|style)/.test(key!) ? '' : (double ?? single!)));
  return [markup.replace(/<[^>]*>/g, ''), ...attributes].map(unescapeXml);
}
