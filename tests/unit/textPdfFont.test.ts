/** Fonts in a PDF: what the codes in a string mean, and how to write new text with the same font. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PDFArray, PDFDict, PDFName, PDFRef, PDFString, type PDFContext, type PDFObject } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { CffFont } from '@/pdf/text/cff';
import type { CMapLoader } from '@/pdf/text/cmap';
import { loadPdfFont, type PdfFont } from '@/pdf/text/pdfFont';
import { characterMap, makeType1, openType, standardFont } from '../helpers/fonts';
import { drawnFont, latin1, rawPdf, subsetFont } from '../helpers/rawPdf';

const load: CMapLoader = async (name) =>
  new Uint8Array(await readFile(resolve(import.meta.dirname, `../../public/vendor/pdfjs/cmaps/${name}.bcmap`)));

/** Builds a one-page PDF with a single font, saves and reloads it, and opens that font. */
async function open(build: (context: PDFContext) => Promise<PDFRef> | PDFRef): Promise<PdfFont> {
  const doc = await rawPdf(async (context) => [{ content: '', resources: { Font: { F1: await build(context) } } }]);
  const fonts = doc.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
  return loadPdfFont('font', fonts.lookup(PDFName.of('F1'), PDFDict), fonts.get(PDFName.of('F1')) as PDFRef, load);
}

const text = (font: PdfFont, data: string | Uint8Array) =>
  font.decode(typeof data === 'string' ? latin1(data) : data).map((g) => g.text ?? '?').join('');
const widths = (font: PdfFont, data: string) => font.decode(latin1(data)).map((g) => g.width);

const type1 = (context: PDFContext, entries: Record<string, unknown>) =>
  context.register(context.obj({ Type: 'Font', Subtype: 'Type1', ...entries } as Parameters<PDFContext['obj']>[0]) as PDFObject);

describe('fonts that are not embedded', () => {
  it('reads WinAnsi text with the built-in metrics', async () => {
    const font = await open((c) => type1(c, { BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    expect(text(font, 'Caf\xe9 \x80 \x93x\x94')).toBe('Café € “x”');
    expect(widths(font, 'Ai ')).toEqual([0.667, 0.222, 0.278]);
    expect(font.encode('é€')).toEqual([{ code: 0xe9, length: 1, width: 0.556, text: 'é' }, { code: 0x80, length: 1, width: 0.556, text: '€' }]);
    expect(font.encode('Ж')).toBeUndefined();
  });

  it('applies /Differences and uses the names for text', async () => {
    const font = await open((c) =>
      type1(c, { BaseFont: 'Times-Roman', Encoding: { BaseEncoding: 'WinAnsiEncoding', Differences: [1, 'fi', 'Lslash', 65, 'alpha'] } }),
    );
    expect(text(font, '\x01\x02AB')).toBe('fiŁαB');
    expect(font.encode('fi')!.map((g) => g.code)).toEqual([1]);
  });

  it('knows the encodings of Symbol and ZapfDingbats', async () => {
    expect(text(await open((c) => type1(c, { BaseFont: 'Symbol' })), 'ab')).toBe('αβ');
    expect(text(await open((c) => type1(c, { BaseFont: 'ZapfDingbats' })), '4')).toBe('✔');
  });

  it('uses /Widths, and the missing width outside of them', async () => {
    const font = await open((c) =>
      type1(c, {
        BaseFont: 'Verdana', Encoding: 'WinAnsiEncoding', FirstChar: 65, LastChar: 66, Widths: [700, 710],
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'Verdana', Flags: 32, MissingWidth: 500, Ascent: 1005, Descent: -210 },
      }),
    );
    expect(widths(font, 'ABC')).toEqual([0.7, 0.71, 0.5]);
    expect(font.ascent).toBeCloseTo(1.005);
    expect(font.descent).toBeCloseTo(-0.21);
  });

  it('reads Japanese text with a predefined character map', async () => {
    const font = await open((c) =>
      type1(c, {
        Subtype: 'Type0', BaseFont: 'MS-Gothic-90ms-RKSJ-H', Encoding: '90ms-RKSJ-H',
        DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'MS-Gothic', DW: 1000, W: [231, 325, 500], CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Japan1'), Supplement: 2 } }],
      }),
    );
    expect(text(font, '\x82\xa0A')).toBe('あA');
    expect(widths(font, '\x82\xa0A')).toEqual([1, 0.5]);
    expect(font.encode('いB')).toEqual([{ code: 0x82a2, length: 2, width: 1, text: 'い' }, { code: 0x42, length: 1, width: 0.5, text: 'B' }]);
  });
});

describe('embedded fonts', () => {
  it('reads and writes with a subset, but only letters the subset contains', async () => {
    let encoded = '';
    const font = await open(async (c) => {
      const { ref, encode } = await subsetFont(c, 'Invoice 123');
      encoded = encode('Invoice 3');
      return ref;
    });
    const data = Uint8Array.from(encoded.slice(1, -1).match(/../g)!, (h) => Number.parseInt(h, 16));
    expect(text(font, data)).toBe('Invoice 3');
    expect(font.decode(data)[0]!.length).toBe(2);
    expect(font.encode('voice 21')!.map((g) => g.length)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
    expect(font.encode('R')).toBeUndefined();
    expect(font.encode('noR')).toBeUndefined();
  });

  it('falls back to the font program when a composite font has no ToUnicode map', async () => {
    let encoded = '';
    const font = await open(async (c) => {
      const file = c.register(c.flateStream(await standardFont('LiberationSans-Regular.ttf')));
      const { ref, encode } = await subsetFont(c, 'Hello', { toUnicode: false });
      encoded = encode('Hello');
      // Embed the complete program: it still has its own character map.
      const descendants = c.lookup(ref, PDFDict).lookup(PDFName.of('DescendantFonts'), PDFArray);
      descendants.lookup(0, PDFDict).lookup(PDFName.of('FontDescriptor'), PDFDict).set(PDFName.of('FontFile2'), file);
      return ref;
    });
    const data = Uint8Array.from(encoded.slice(1, -1).match(/../g)!, (h) => Number.parseInt(h, 16));
    expect(text(font, data)).toBe('Hello');
  });

  it('uses the encoding inside a Type 1 program, and knows which glyphs it has', async () => {
    const font = await open((c) => {
      const { bytes, length1, length2 } = makeType1(['H', 'i', 'space'], { 1: 'H', 2: 'i', 3: 'space' });
      const file = c.register(c.flateStream(bytes, { Length1: length1, Length2: length2, Length3: 0 }));
      return type1(c, {
        BaseFont: 'XYZABC+CMR10', FirstChar: 1, LastChar: 3, Widths: [750, 278, 250],
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'XYZABC+CMR10', Flags: 4, FontFile: file },
      });
    });
    expect(text(font, '\x01\x02')).toBe('Hi');
    expect(font.encode('iH')!.map((g) => g.code)).toEqual([2, 1]);
    expect(font.encode('A')).toBeUndefined();
    expect(font.family).toBe('CMR10');
  });

  it('writes a space with the code that the encoding names', async () => {
    const all = { FirstChar: 0, LastChar: 255, Widths: Array.from({ length: 256 }, () => 500), Encoding: 'WinAnsiEncoding' };
    const descriptor = { Type: 'FontDescriptor', FontName: 'Garamond', Flags: 34 };
    const program = await standardFont('FoxitSerif.pfb');
    const space = CffFont.parse(program)!.glyphByName('space');
    // As fonts from Adobe have it: a tab is a space too, but only for apps that look here.
    const wrapped = openType({ 'CFF ': program, cmap: characterMap({ 9: space, 13: space, 32: space }, { 32: space }) });
    const byName = await open((c) =>
      type1(c, { BaseFont: 'Garamond', ...all, FontDescriptor: { ...descriptor, FontFile3: c.register(c.flateStream(wrapped, { Subtype: 'OpenType' })) } }),
    );
    expect(text(byName, 'a\tb')).toBe('a?b');
    expect(byName.encode('a b')!.map((g) => g.code)).toEqual([97, 32, 98]);

    // Another way to say it, which is meant for reading.
    const mapped = await open((c) =>
      type1(c, {
        BaseFont: 'Garamond', ...all, ToUnicode: c.register(c.flateStream(latin1('1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <09> <0020> <20> <0020> endbfchar'))),
        FontDescriptor: { ...descriptor, FontFile3: c.register(c.flateStream(program, { Subtype: 'Type1C' })) },
      }),
    );
    expect(text(mapped, '\t ')).toBe('  ');
    expect(mapped.encode(' ')![0]!.code).toBe(32);
  });

  it('does not trust an encoding that names glyphs the program does not have', async () => {
    const font = await open(async (c) => {
      const file = c.register(c.flateStream(await standardFont('FoxitSerif.pfb'), { Subtype: 'Type1C' }));
      return type1(c, {
        BaseFont: 'QWERTY+Garamond', FirstChar: 65, LastChar: 67, Widths: [700, 600, 650], Encoding: { Differences: [65, 'A', 'Omega.alt', 'C'] },
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'QWERTY+Garamond', Flags: 34, FontFile3: file },
      });
    });
    expect(font.encode('AC')!.map((g) => g.code)).toEqual([65, 67]);
    expect(font.encode('Ω')).toBeUndefined(); // named, but not in the program
    expect(font.encode('D')).toBeUndefined(); // in the program, but no code and no width
    expect(font.serif).toBe(true);
  });

  it('reads codes that a built-in encoding leaves out as standard letters', async () => {
    const font = await open((c) => {
      const { bytes, length1, length2 } = makeType1(['A', 's'], { 65: 'A' });
      const file = c.register(c.flateStream(bytes, { Length1: length1, Length2: length2, Length3: 0 }));
      return type1(c, {
        BaseFont: 'XYZABC+Neue', FirstChar: 65, LastChar: 65, Widths: [750], Encoding: { Type: 'Encoding', Differences: [1, 'fi'] },
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'XYZABC+Neue', Flags: 4, FontFile: file },
      });
    });
    expect(text(font, 'As')).toBe('As');
  });

  it('uses the glyph names of a TrueType program without a Unicode map', async () => {
    const font = await open(async (c) => {
      const { ref } = await subsetFont(c, 'Hello', { toUnicode: false });
      const source = await standardFont('LiberationSans-Regular.ttf');
      const without = source.slice();
      // Rename the cmap table, as if the producer had dropped it.
      const at = new TextDecoder('latin1').decode(without.subarray(0, 400)).indexOf('cmap');
      without[at] = 0x78;
      const descendants = c.lookup(ref, PDFDict).lookup(PDFName.of('DescendantFonts'), PDFArray);
      descendants.lookup(0, PDFDict).lookup(PDFName.of('FontDescriptor'), PDFDict).set(PDFName.of('FontFile2'), c.register(c.flateStream(without)));
      return ref;
    });
    expect(text(font, new Uint8Array([0, 0x24, 0, 0x25]))).toBe('AB');
  });

  it('believes that a code works once the document itself uses it', async () => {
    const font = await open(async (c) => {
      const file = c.register(c.flateStream(await standardFont('FoxitSerif.pfb'), { Subtype: 'Type1C' }));
      return type1(c, {
        BaseFont: 'QWERTY+Garamond', FirstChar: 65, LastChar: 66, Widths: [700, 600], Encoding: { Differences: [65, 'A', 'odd.name'] },
        ToUnicode: c.register(c.flateStream(latin1('2 beginbfchar <41> <0041> <42> <03A9> endbfchar'))),
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'QWERTY+Garamond', Flags: 34, FontFile3: file },
      });
    });
    expect(font.encode('Ω')).toBeUndefined();
    font.markUsed(0x42);
    expect(font.encode('Ω')!.map((g) => g.code)).toEqual([0x42]);
  });

  it('reads simple TrueType fonts through their character map', async () => {
    const font = await open(async (c) => {
      const file = c.register(c.flateStream(await standardFont('LiberationSans-Bold.ttf')));
      return type1(c, {
        Subtype: 'TrueType', BaseFont: 'Arial,BoldItalic', Encoding: 'WinAnsiEncoding', FirstChar: 32, LastChar: 122, Widths: new Array(91).fill(600),
        FontDescriptor: { Type: 'FontDescriptor', FontName: 'Arial,BoldItalic', Flags: 32, FontFile2: file },
      });
    });
    expect(text(font, 'Total')).toBe('Total');
    expect(font.encode('Total')).toHaveLength(5);
    expect([font.bold, font.italic, font.serif, font.mono]).toEqual([true, true, false, false]);
    expect(font.family).toBe('Arial');
  });

  it('measures Type 3 fonts with their own matrix', async () => {
    const font = await open((c) => {
      const glyph = c.register(c.stream('600 0 d0 0 0 500 500 re f'));
      return type1(c, {
        Subtype: 'Type3', FontBBox: [0, -100, 600, 700], FontMatrix: [0.002, 0, 0, 0.002, 0, 0], CharProcs: { A: glyph }, FirstChar: 65, LastChar: 66, Widths: [600, 0],
        Encoding: { Type: 'Encoding', Differences: [65, 'A', 'B'] },
      });
    });
    expect(widths(font, 'A')[0]! * font.em).toBeCloseTo(1.2, 6);
    expect(text(font, 'A')).toBe('A');
    expect(font.encode('A')).toHaveLength(1);
    expect(font.encode('B')).toBeUndefined();
  });
});

describe('fonts without a word about their letters', () => {
  const drawn = (letters: string, options: Parameters<typeof drawnFont>[3]): Promise<PdfFont> => open((c) => drawnFont(c, letters, 100, { toUnicode: false, ...options }));

  it('reads glyphs that are named after their code', async () => {
    for (const name of [(c: string) => `a${c.charCodeAt(0)}`, (c: string) => `${c.charCodeAt(0)}`]) expect(text(await drawn('Teaching', { name }), 'Teach')).toBe('Teach');
    expect(text(await drawn('Tech\u00e9', { name: (c) => `a${c.charCodeAt(0)}` }), '\u00e9')).toBe('\u00e9');
  });

  it('takes codes for letters when the widths agree', async () => {
    expect(text(await drawn('quantile copula', { name: (c) => `X${c.charCodeAt(0) * 7}` }), 'quantile')).toBe('quantile');
    const other = await drawn('quantile copula', { name: (c) => `X${c.charCodeAt(0) * 7}`, width: (c) => ((c.charCodeAt(0) * 37) % 11) * 10 + 5 });
    expect(other.decode(Uint8Array.from([113]))[0]!.text).toBeUndefined();
  });
});

describe('names of fonts', () => {
  // As the bytes are written in the files; a "#" stands before each of them.
  const family = async (bytes: string) => (await open((c) => type1(c, { BaseFont: PDFName.of([...latin1(bytes)].map((byte) => `#${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('')) }))).family;

  it('are read in UTF-8', async () => {
    expect(await family('ABCDEE+\xe5\xae\x8b\xe4\xbd\x93')).toBe('宋体');
    expect(await family('ABCDEE+\xe5\xbe\xae\xe8\xbd\xaf\xe9\x9b\x85\xe9\xbb\x91,Bold')).toBe('微软雅黑');
  });

  it('are read in the encodings of Chinese, Japanese and Korean programs', async () => {
    expect(await family('\xcb\xce\xcc\xe5')).toBe('宋体');
    expect(await family('\xb7\xc2\xcb\xce_GB2312')).toBe('仿宋 GB2312');
    expect(await family('\x82l\x82r\x96\xbe\x92\xa9')).toBe('ＭＳ明朝');
    expect(await family('\x82l\x82r \x82o\x83S\x83V\x83b\x83N')).toBe('ＭＳ Ｐゴシック');
    expect(await family('\xb2\xd3\xa9\xfa\xc5\xe9')).toBe('細明體');
    expect(await family('\xbb\xea\xb8\xed\xc1\xb6')).toBe('산명조');
  });

  it('stay as they are when they are no text', async () => {
    expect(await family('Caf\xe9')).toBe('Café');
    expect(await family('Caf\xe9Sans')).toBe('CaféSans');
  });
});

describe('damaged fonts', () => {
  it('never fails on a font dictionary with missing or wrong entries', async () => {
    const variants: Record<string, unknown>[] = [
      {}, { Subtype: 'Type0' }, { Subtype: 'Type0', DescendantFonts: [] }, { Subtype: 'Type0', Encoding: 'Nonsense', DescendantFonts: [{ W: [1, 2] }] },
      { Subtype: 'TrueType', Widths: 'x', FirstChar: 'y' }, { Subtype: 'Type3' }, { Encoding: { Differences: ['A', 1, 2] } }, { Subtype: 'Weird' },
    ];
    for (const entries of variants) {
      const font = await open((c) => type1(c, entries));
      expect(font.decode(latin1('abc')).length, JSON.stringify(entries)).toBeGreaterThan(0);
      expect(() => font.encode('abc')).not.toThrow();
    }
  });
});

describe('hostile fonts', () => {
  it('does not hang on absurd ranges', async () => {
    const huge = 9007199254740992;
    const start = performance.now();
    const font = await open((c) =>
      type1(c, {
        Subtype: 'Type0', BaseFont: 'X', Encoding: 'Identity-H',
        ToUnicode: c.register(c.flateStream(latin1(`${'<00000000> <FFFFFFFF> <0041> '.repeat(400).replace(/^/, '400 beginbfrange ')}endbfrange`))),
        DescendantFonts: [{ Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'X', DW: 1000, W: [huge, huge + 1000, 500, 5, 900000000, 400, -7, -2, 300] }],
      }),
    );
    expect(widths(font, '\x00\x05')).toEqual([0.4]);
    font.encode('A');
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('what a font can write', () => {
  it('is known for every letter, with its width', async () => {
    const font = await open((c) => type1(c, { BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }));
    const texts = font.writableTexts();
    expect([texts.get('A'), texts.get(' '), texts.get('\u00a0'), texts.get('€'), texts.get('Ж')]).toEqual([0.667, 0.278, 0.278, 0.556, undefined]);
  });

  it('includes letters that only the font program knows', async () => {
    const font = await open(async (c) => (await subsetFont(c, 'abc', { toUnicode: false, whole: true })).ref);
    expect(font.writableTexts().get('W')).toBeUndefined(); // no width in the file
    expect([...'abc'].map((c) => font.writableTexts().get(c))).toEqual([0.556, 0.556, 0.5]);
    expect(font.encode('cab')?.map((g) => g.code)).toEqual([0x46, 0x44, 0x45]);
  });

  it('remembers the codes that are found in use', async () => {
    const font = await open(async (c) => (await subsetFont(c, 'abc')).ref);
    font.markUsed(0x44);
    font.markUsed(0x44);
    font.markUsed(0x46);
    expect(font.usedCodes).toEqual([0x44, 0x46]);
  });
});
