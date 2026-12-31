/** The tables that say which letter each code of a font shows. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAC_ROMAN_ENCODING, STANDARD_ENCODING, SYMBOL_ENCODING, WIN_ANSI_ENCODING, ZAPF_DINGBATS_ENCODING } from '@/pdf/text/data/encodings';

const pdfjs = readFileSync('node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs', 'utf8');
/** The same table in PDF.js, which has '' for codes that show nothing. */
const inPdfjs = (name: string): (string | undefined)[] => (JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`).exec(pdfjs)![1]!) as string[]).map((glyph) => glyph || undefined);

describe('the encodings of fonts', () => {
  it.each([
    ['StandardEncoding', STANDARD_ENCODING],
    ['WinAnsiEncoding', WIN_ANSI_ENCODING],
    ['MacRomanEncoding', MAC_ROMAN_ENCODING],
    ['SymbolSetEncoding', SYMBOL_ENCODING],
    ['ZapfDingbatsEncoding', ZAPF_DINGBATS_ENCODING],
  ])('%s is the same as in PDF.js', (name, table) => {
    expect(table).toEqual(inPdfjs(name));
  });
});
