/** Reads text the way it is stored in properties, notes and bookmarks. */
import { pdfDocEncodingDecode } from '@cantoo/pdf-lib';

/** The bytes at the start of a text that tell its encoding. */
const MARKS: [encoding: string, mark: number[]][] = [
  ['utf-16be', [0xfe, 0xff]],
  ['utf-16le', [0xff, 0xfe]],
  ['utf-8', [0xef, 0xbb, 0xbf]],
];

export function decodeTextString(bytes: Uint8Array): string {
  const encoding = MARKS.find(([, mark]) => mark.every((byte, i) => bytes[i] === byte))?.[0];
  const text = encoding ? new TextDecoder(encoding).decode(bytes) : decodeWithoutMark(bytes);
  // eslint-disable-next-line no-control-regex -- the escape character marks a language code
  return text.replace(/\u001b[A-Za-z]{2,8}(?:-?[A-Za-z]{2})?\u001b/g, '');
}

/** Part by part, because the library can't decode a long script at once. */
function decodeWithoutMark(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += pdfDocEncodingDecode(bytes.subarray(i, i + 8192));
  return text;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

export function unescapeXml(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|quot|apos|amp));/gi, (whole, hex: string | undefined, decimal: string | undefined, entity: string | undefined) => {
    if (entity) return ENTITIES[entity.toLowerCase()]!;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}
