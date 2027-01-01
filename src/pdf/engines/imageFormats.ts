/**
 * Image format detection and header parsing (no decoding).
 * Signatures are checked from the actual bytes, never trusted from file names.
 */
import { unzlibSync } from 'fflate';

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'bmp' | 'avif';

export function sniffImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  if (ascii(bytes, 0, 4) === 'GIF8') return 'gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'bmp';
  if (ascii(bytes, 4, 4) === 'ftyp' && /avi[fs]|mif1/.test(ascii(bytes, 8, 4))) return 'avif';
  return null;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let s = '';
  for (let i = offset; i < offset + length && i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** A chunk of a PNG file; its content is from `start` to `end`. */
interface Chunk {
  type: string;
  start: number;
  end: number;
}

function pngChunks(bytes: Uint8Array): Chunk[] {
  const view = viewOf(bytes);
  const chunks: Chunk[] = [];
  for (let at = 8; at + 12 <= bytes.length; ) {
    const end = at + 8 + view.getUint32(at);
    if (end + 4 > bytes.length) break;
    chunks.push({ type: ascii(bytes, at + 4, 4), start: at + 8, end });
    at = end + 4;
  }
  return chunks;
}

/** A segment of a JPEG file, whose marker is at `at` and whose content is from `start` to `end`. */
interface Segment {
  marker: number;
  at: number;
  start: number;
  end: number;
}

/** The segments with content that come before the image data. */
function jpegSegments(bytes: Uint8Array): Segment[] {
  const view = viewOf(bytes);
  const segments: Segment[] = [];
  let at = 2;
  while (at + 4 <= bytes.length) {
    const marker = bytes[at + 1]!;
    if (bytes[at] !== 0xff || marker === 0xff) {
      at++; // padding
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) break;
    const length = view.getUint16(at + 2);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) break;
    segments.push({ marker, at, start: at + 4, end });
    at = end;
  }
  return segments;
}

const isExif = (bytes: Uint8Array, { marker, start }: Segment): boolean => marker === 0xe1 && ascii(bytes, start, 4) === 'Exif';

export interface ImageHeaderInfo {
  width: number;
  height: number;
  /** EXIF orientation 1-8 (1 = normal). */
  orientation: number;
}

export function readPngHeader(bytes: Uint8Array): ImageHeaderInfo | null {
  if (bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return null;
  const view = viewOf(bytes);
  const exif = pngChunks(bytes).find(({ type }) => type === 'eXIf');
  const orientation = exif ? readExifOrientation(view, exif.start, exif.end) : null;
  return { width: view.getUint32(16), height: view.getUint32(20), orientation: orientation ?? 1 };
}

/** The PDF library refuses animated PNG files and mixes up the colours of interlaced ones; browsers read both. */
export function isPlainPng(bytes: Uint8Array): boolean {
  const interlaceMethod = bytes[28];
  return interlaceMethod === 0 && !pngChunks(bytes).some(({ type }) => type === 'acTL');
}

export function readJpegHeader(bytes: Uint8Array): ImageHeaderInfo | null {
  const view = viewOf(bytes);
  let orientation = 1;
  let size: { width: number; height: number } | null = null;
  for (const segment of jpegSegments(bytes)) {
    const { marker, start, end } = segment;
    if (isExif(bytes, segment)) orientation = readExifOrientation(view, start + 6, end) ?? 1;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && start + 5 <= end) size = { height: view.getUint16(start + 1), width: view.getUint16(start + 3) };
  }
  return size ? { ...size, orientation } : null;
}

function readExifOrientation(view: DataView, tiffStart: number, end: number): number | null {
  if (tiffStart + 8 > end) return null;
  const order = view.getUint16(tiffStart);
  const little = order === 0x4949;
  if (!little && order !== 0x4d4d) return null;
  const ifdOffset = view.getUint32(tiffStart + 4, little);
  const ifd = tiffStart + ifdOffset;
  if (ifd + 2 > end) return null;
  const entries = view.getUint16(ifd, little);
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) return null;
    if (view.getUint16(entry, little) === 0x0112) {
      const value = view.getUint16(entry + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return null;
}

/** Returns true if the EXIF orientation swaps width and height. */
export function orientationSwapsAxes(orientation: number): boolean {
  return orientation >= 5 && orientation <= 8;
}

/**
 * Removes EXIF (APP1 "Exif") segments so decoders don't apply the orientation
 * tag; used where the PDF already handles orientation in its placement matrix.
 */
export function stripExifSegments(bytes: Uint8Array): Uint8Array {
  return keepSegments(bytes, (segment) => !isExif(bytes, segment));
}

/** Removes the padding that JPEG files may have between their segments. */
export function stripJpegPadding(bytes: Uint8Array): Uint8Array {
  return keepSegments(bytes, () => true);
}

function keepSegments(bytes: Uint8Array, keep: (segment: Segment) => boolean): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const segments = jpegSegments(bytes);
  const imageData = segments.at(-1)?.end ?? 2;
  const head = concat([bytes.subarray(0, 2), ...segments.filter(keep).map(({ at, end }) => bytes.subarray(at, end))]);
  return head.length === imageData ? bytes : concat([head, bytes.subarray(imageData)]);
}

/** A colour profile (ICC) and the colours it is made for: `RGB`, `GRAY` or `CMYK`. */
export interface ColorProfile {
  colors: string;
  bytes: Uint8Array;
}

/** The colour profile of an image. Phones and Macs use one for colours beyond the usual range. */
export function readColorProfile(kind: 'jpeg' | 'png', bytes: Uint8Array): ColorProfile | null {
  const profile = kind === 'jpeg' ? jpegProfile(bytes) : pngProfile(bytes);
  const isComplete = profile && profile.length >= 128 && ascii(profile, 36, 4) === 'acsp' && viewOf(profile).getUint32(0) <= profile.length;
  return isComplete ? { colors: ascii(profile, 16, 4).trim(), bytes: profile } : null;
}

/** Long profiles are cut into numbered segments. */
function jpegProfile(bytes: Uint8Array): Uint8Array {
  const parts = jpegSegments(bytes).filter(({ marker, start }) => marker === 0xe2 && ascii(bytes, start, 12) === 'ICC_PROFILE\0');
  parts.sort((a, b) => bytes[a.start + 12]! - bytes[b.start + 12]!);
  return concat(parts.map(({ start, end }) => bytes.subarray(start + 14, end)));
}

/** The compressed profile follows its name, a zero and the number of the compression method. */
function pngProfile(bytes: Uint8Array): Uint8Array | null {
  const chunk = pngChunks(bytes).find(({ type }) => type === 'iCCP');
  if (!chunk) return null;
  try {
    return unzlibSync(bytes.subarray(bytes.indexOf(0, chunk.start) + 2, chunk.end));
  } catch {
    return null;
  }
}
