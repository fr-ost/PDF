/**
 * Font programs inside PDFs. Most files embed only the letters they use, so
 * before the editor types with a document's own font it has to know which
 * letters that font really contains.
 */
import { describe, expect, it } from 'vitest';
import { CffFont } from '@/pdf/text/cff';
import { TrueTypeFont, boxFont, subsetTrueType } from '@/pdf/text/trueType';
import { Type1Font } from '@/pdf/text/type1';
import { makeType1, standardFont } from '../helpers/fonts';

describe('TrueType programs', () => {
  it('finds glyphs by character and reads their widths', async () => {
    const font = TrueTypeFont.parse(await standardFont('LiberationSans-Regular.ttf'))!;
    expect(font.unitsPerEm).toBe(2048);
    const a = font.glyphForUnicode(0x41);
    expect(a).toBeGreaterThan(0);
    expect(font.advance(a) / font.unitsPerEm).toBeCloseTo(0.667, 3);
    expect(font.hasOutline(a)).toBe(true);
    expect(font.hasOutline(font.glyphForUnicode(0x20))).toBe(false);
    expect(font.glyphForUnicode(0x20ac)).toBeGreaterThan(0);
    expect(font.glyphForUnicode(0x1f600)).toBe(0);
    expect(font.glyphForUnicode(0x1ffff)).toBe(0);
    expect(font.unicodeForGlyph(a)).toBe(0x41);
  });

  it('keeps glyph numbers and drops unused outlines when it makes a subset', async () => {
    const source = await standardFont('LiberationSans-Regular.ttf');
    const font = TrueTypeFont.parse(source)!;
    const keep = [...'Ré'].map((c) => font.glyphForUnicode(c.codePointAt(0)!));
    const bytes = subsetTrueType(source, new Set(keep))!;
    expect(bytes.length).toBeLessThan(source.length / 3);
    const subset = TrueTypeFont.parse(bytes)!;
    for (const glyph of keep) {
      expect(subset.hasOutline(glyph)).toBe(true);
      expect(subset.advance(glyph)).toBe(font.advance(glyph));
    }
    // "é" is built from "e" and an accent, which must stay as well.
    expect(font.componentsOf(keep[1]!).length).toBeGreaterThan(0);
    for (const part of font.componentsOf(keep[1]!)) expect(subset.hasOutline(part)).toBe(true);
    expect(subset.hasOutline(font.glyphForUnicode(0x51))).toBe(false);
  });

  it('refuses data that is not a font', async () => {
    expect(TrueTypeFont.parse(new Uint8Array(3))).toBeUndefined();
    expect(TrueTypeFont.parse(new Uint8Array(400).fill(7))).toBeUndefined();
    const cut = (await standardFont('LiberationSans-Regular.ttf')).slice(0, 700);
    expect(() => TrueTypeFont.parse(cut)?.hasOutline(5)).not.toThrow();
  });
});

describe('the font of invisible text', () => {
  it('has an empty glyph, and a box for each width', () => {
    const data = boxFont([280, 1000]);
    const font = TrueTypeFont.parse(data)!;
    expect([font.glyphCount, font.unitsPerEm, font.ascent, font.descent]).toEqual([3, 1000, 800, -200]);
    expect([0, 1, 2].map((glyph) => font.advance(glyph))).toEqual([0, 280, 1000]);
    expect([0, 1, 2].map((glyph) => font.outline(glyph).length > 0)).toEqual([false, true, true]);
    expect(subsetTrueType(data, new Set([2]))).toBeDefined();
  });
});

describe('CFF programs', () => {
  it('lists glyph names, outlines and the built-in encoding', async () => {
    const font = CffFont.parse(await standardFont('FoxitSerif.pfb'))!;
    expect(font.isCid).toBe(false);
    expect(font.glyphCount).toBe(230);
    const a = font.glyphByName('A');
    expect(a).toBeGreaterThan(0);
    expect(font.hasOutline(a)).toBe(true);
    expect(font.hasOutline(font.glyphByName('space'))).toBe(false);
    expect(font.glyphByName('nonsense')).toBe(0);
    expect(font.encoding[0x41]).toBe('A');
    const symbol = CffFont.parse(await standardFont('FoxitSymbol.pfb'))!;
    expect(symbol.glyphByName('alpha')).toBeGreaterThan(0);
  });

  it('refuses data that is not a font', () => {
    expect(CffFont.parse(new Uint8Array(2))).toBeUndefined();
    expect(CffFont.parse(Uint8Array.of(1, 0, 4, 1, 0, 5, 9, 9, 9, 9, 9, 9))).toBeUndefined();
  });
});

describe('Type 1 programs', () => {
  it('reads the glyph names from the encrypted part and the built-in encoding', () => {
    const { bytes } = makeType1(['A', 'space', 'a.alt'], { 1: 'A', 2: 'a.alt' });
    const font = Type1Font.parse(bytes)!;
    expect(font.has('A')).toBe(true);
    expect(font.has('a.alt')).toBe(true);
    expect(font.has('B')).toBe(false);
    expect(font.encoding[1]).toBe('A');
    expect(font.encoding[2]).toBe('a.alt');
    expect(font.encoding[3]).toBeUndefined();
  });

  it('understands StandardEncoding, hexadecimal data and the PFB file format', () => {
    const { bytes, length1, length2 } = makeType1(['A', 'B']);
    expect(Type1Font.parse(bytes)!.encoding[0x42]).toBe('B');
    const hex = Array.from(bytes.slice(length1, length1 + length2), (b) => b.toString(16).padStart(2, '0')).join('');
    const asHex = new Uint8Array([...bytes.slice(0, length1), ...new TextEncoder().encode(hex), ...bytes.slice(length1 + length2)]);
    expect(Type1Font.parse(asHex)!.has('B')).toBe(true);
    const segment = (type: number, data: Uint8Array) => [0x80, type, data.length & 255, data.length >> 8, 0, 0, ...data];
    const pfb = Uint8Array.from([...segment(1, bytes.slice(0, length1)), ...segment(2, bytes.slice(length1, length1 + length2)), 0x80, 3]);
    expect(Type1Font.parse(pfb)!.has('A')).toBe(true);
  });

  it('refuses data that is not a font', () => {
    expect(Type1Font.parse(new Uint8Array(50))).toBeUndefined();
  });
});
