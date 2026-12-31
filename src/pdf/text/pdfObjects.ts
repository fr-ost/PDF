/** Small, forgiving accessors for pdf-lib objects: wrong types read as missing. */
import { Inflate } from 'fflate';
import { PDFArray, PDFDict, PDFFlateStream, PDFName, PDFNumber, PDFRawStream, PDFStream, decodePDFRawStream, type PDFObject } from '@cantoo/pdf-lib';

export const name = (key: string): PDFName => PDFName.of(key);

export function lookup(dict: PDFDict | undefined, key: string): PDFObject | undefined {
  try {
    return dict?.lookup(PDFName.of(key));
  } catch {
    return undefined;
  }
}

export function asNumber(value: unknown): number | undefined {
  if (!(value instanceof PDFNumber)) return undefined;
  const n = value.asNumber();
  return Number.isFinite(n) ? n : undefined;
}

export const asName = (value: unknown): string | undefined => (value instanceof PDFName ? value.decodeText() : undefined);
export const getNumber = (dict: PDFDict | undefined, key: string): number | undefined => asNumber(lookup(dict, key));
export const getName = (dict: PDFDict | undefined, key: string): string | undefined => asName(lookup(dict, key));

/** A dictionary, or the dictionary of a stream. */
export function getDict(dict: PDFDict | undefined, key: string): PDFDict | undefined {
  const value = lookup(dict, key);
  return value instanceof PDFDict ? value : value instanceof PDFStream ? value.dict : undefined;
}

export function getArray(dict: PDFDict | undefined, key: string): PDFArray | undefined {
  const value = lookup(dict, key);
  return value instanceof PDFArray ? value : undefined;
}

export function getStream(dict: PDFDict | undefined, key: string): PDFStream | undefined {
  const value = lookup(dict, key);
  return value instanceof PDFStream ? value : undefined;
}

export function getNumbers(dict: PDFDict | undefined, key: string, count: number): number[] | undefined {
  const array = getArray(dict, key);
  if (!array || array.size() < count) return undefined;
  const numbers = Array.from({ length: count }, (_, i) => asNumber(array.lookup(i)));
  return numbers.every((n) => n !== undefined) ? (numbers as number[]) : undefined;
}

/** Bytes as text with one letter per byte. (What browsers call "latin1" turns some bytes into other letters.) */
export function rawText(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return text;
}

/** The decoded bytes of a stream, or undefined when they cannot be decoded. */
export function streamBytes(stream: PDFStream | undefined): Uint8Array | undefined {
  try {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    if (stream instanceof PDFFlateStream) return stream.getUnencodedContents();
    return stream?.getContents();
  } catch {
    return stream instanceof PDFRawStream && !stream.transform && getName(stream.dict, 'Filter') === 'FlateDecode' ? inflatePart(stream.contents) : undefined;
  }
}

/** Whatever can be read of a compressed stream that is cut off or has a wrong checksum. */
function inflatePart(data: Uint8Array): Uint8Array | undefined {
  const chunks: Uint8Array[] = [];
  try {
    new Inflate((chunk) => chunks.push(chunk)).push(data.subarray(2), false);
  } catch {
    // The chunks before the damage are still good.
  }
  if (chunks.length === 0) return undefined;
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
