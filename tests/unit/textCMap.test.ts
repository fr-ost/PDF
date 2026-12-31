/** Character maps: how the bytes of a PDF string become glyphs and Unicode text. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPredefinedCMap, parseCMap, type CMapLoader } from '@/pdf/text/cmap';
import { glyphNameToText } from '@/pdf/text/glyphNames';

const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const load: CMapLoader = async (name) =>
  new Uint8Array(await readFile(resolve(import.meta.dirname, `../../public/vendor/pdfjs/cmaps/${name}.bcmap`)));

describe('character maps', () => {
  it('reads a ToUnicode map with single characters, ranges, lists and ligatures', async () => {
    const map = await parseCMap(
      bytes(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange
3 beginbfchar <0003> <0020> <000F> <00660069> <0010> <D83DDE00> endbfchar
2 beginbfrange <0024> <0026> <0041> <0030> <0032> [<0061> <0062> <00630064>] endbfrange
endcmap end end`),
      load,
    );
    expect(map.text.get(0x03)).toBe(' ');
    expect(map.text.get(0x0f)).toBe('fi');
    expect(map.text.get(0x10)).toBe('😀');
    expect([0x24, 0x25, 0x26].map((c) => map.text.get(c)).join('')).toBe('ABC');
    expect([0x30, 0x31, 0x32].map((c) => map.text.get(c)).join('|')).toBe('a|b|cd');
  });

  it('copes with destinations that lost their leading zeros and ranges that run over a byte', async () => {
    const map = await parseCMap(bytes('2 beginbfrange <01> <02> <41> <10> <12> <00FF> endbfrange 1 beginbfchar <05> <20> endbfchar'), load);
    expect(map.text.get(1)).toBe('A');
    expect(map.text.get(2)).toBe('B');
    expect(map.text.get(0x11)).toBe('\u0100');
    expect(map.text.get(5)).toBe(' ');
  });

  it('splits a string into codes of one and two bytes by code space', async () => {
    const map = await parseCMap(
      bytes(`2 begincodespacerange <00> <80> <8140> <9FFC> endcodespacerange
1 begincidrange <20> <7e> 1 endcidrange 1 begincidchar <8140> 633 endcidchar /WMode 1 def`),
      load,
    );
    const data = Uint8Array.of(0x41, 0x81, 0x40, 0x42);
    expect(map.read(data, 0)).toEqual({ code: 0x41, length: 1 });
    expect(map.read(data, 1)).toEqual({ code: 0x8140, length: 2 });
    expect(map.cid(0x41)).toBe(34);
    expect(map.cid(0x8140)).toBe(633);
    expect(map.vertical).toBe(true);
  });

  it('always makes progress on codes outside every code space and at the end of the data', async () => {
    const map = await parseCMap(bytes('1 begincodespacerange <8140> <9FFC> endcodespacerange'), load);
    expect(map.read(Uint8Array.of(0x20, 0x20), 0).length).toBe(1);
    expect(map.read(Uint8Array.of(0x81), 0).length).toBe(1);
  });

  it('knows the identity maps and loads packed predefined maps with their parents', async () => {
    const identity = await loadPredefinedCMap('Identity-V', load);
    expect(identity!.vertical).toBe(true);
    expect(identity!.cid(0x1234)).toBe(0x1234);
    expect(identity!.read(Uint8Array.of(0x12, 0x34), 0)).toEqual({ code: 0x1234, length: 2 });

    const sjis = await loadPredefinedCMap('90ms-RKSJ-V', load); // extends 90ms-RKSJ-H
    expect(sjis!.vertical).toBe(true);
    expect(sjis!.cid(0x82a0)).toBe(843);
    const toText = await loadPredefinedCMap('Adobe-Japan1-UCS2', load);
    expect(toText!.text.get(843)).toBe('あ');
  });

  it('returns nothing for an unknown or unsafe map name', async () => {
    expect(await loadPredefinedCMap('No-Such-Map', load)).toBeUndefined();
    expect(await loadPredefinedCMap('../../secret', load)).toBeUndefined();
  });
});

describe('glyph names', () => {
  it('turns names into text the way the Adobe Glyph List specifies', () => {
    expect(glyphNameToText('A')).toBe('A');
    expect(glyphNameToText('Euro')).toBe('€');
    expect(glyphNameToText('a.sc')).toBe('a');
    expect(glyphNameToText('uni0416')).toBe('Ж');
    expect(glyphNameToText('uni00410301')).toBe('A\u0301');
    expect(glyphNameToText('u1F600')).toBe('😀');
    expect(glyphNameToText('f_f_i')).toBe('ffi');
    expect(glyphNameToText('T_h')).toBe('Th');
  });

  it('spells out ligatures so each letter can be edited', () => {
    expect(glyphNameToText('fi')).toBe('fi');
    expect(glyphNameToText('ffl')).toBe('ffl');
  });

  it('knows dingbats only for the dingbats font, and nothing for private names', () => {
    expect(glyphNameToText('a20', true)).toBe('✔');
    expect(glyphNameToText('a20')).toBeUndefined();
    expect(glyphNameToText('g123')).toBeUndefined();
    expect(glyphNameToText('.notdef')).toBeUndefined();
    expect(glyphNameToText('constructor')).toBeUndefined();
  });
});
