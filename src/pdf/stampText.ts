/**
 * Text that is printed onto pages: watermarks and page numbers. It is written
 * with the standard fonts, which every PDF app has, or with the fonts that come
 * with the extension if it has letters that those lack. Letters of other
 * scripts are drawn by the browser and printed as a picture.
 */
import { isWinAnsiChar } from './winAnsi';

/** Letters as a picture. All measures are for a font size of 1. */
export interface LetterPicture {
  /** A PNG with a transparent background. */
  bytes: Uint8Array;
  /** How much room the text takes up. What follows it starts there. */
  advance: number;
  /** Where the picture starts, seen from the start of the text. Letters may reach beyond it. */
  left: number;
  width: number;
  height: number;
  /** How much of the picture is below the baseline of its first line. */
  depth: number;
}

/** What Arimo, Tinos and Cousine have in all their styles: Latin, Greek and Cyrillic letters, and common signs. */
const BUNDLED = new RegExp(
  '[\\u0300-\\u0304\\u0306-\\u030c\\u031b\\u0323-\\u0328\\u0100-\\u0236\\u0238-\\u024f\\u0259\\u02bb\\u02bc\\u02c6\\u02c7\\u02c9\\u02d8-\\u02dd' +
  '\\u0384-\\u038a\\u038c\\u038e-\\u03a1\\u03a3-\\u03ce\\u03d0-\\u0513\\u1e00-\\u1e9b\\u1e9e\\u1ea0-\\u1ef9' +
  '\\u2012-\\u2015\\u2030\\u2032-\\u2034\\u203c\\u2044\\u2090-\\u2094\\u20a0-\\u20b5\\u2105\\u2113\\u2116\\u2117\\u2126\\u212e\\u2153\\u2154\\u215b-\\u215e' +
  '\\u2190-\\u2195\\u2202\\u2206\\u220f\\u2211\\u2212\\u2215\\u221a\\u221e\\u222b\\u2248\\u2260\\u2264\\u2265\\u25a0\\u25a1\\u25b2\\u25ba\\u25bc\\u25c4\\u25ca\\u25cb\\u25cf]',
);

/** One line without characters that cannot be seen. Letters and their accents are one character where possible. */
export const printable = (text: string): string => text.normalize('NFC').replace(/\p{Cf}/gu, '').replace(/\s*[\n\r]\s*|\s/g, ' ');

/** The letters of a text that none of the fonts has. */
export function unwritable(text: string): string[] {
  return [...new Set(printable(text))].filter((char) => !isWinAnsiChar(char) && !BUNDLED.test(char));
}
