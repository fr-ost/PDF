/** Typing into text: what the browser's text field reports becomes a change of single characters. */
import { describe, expect, it } from 'vitest';
import { lengthOf, plainText, replaceText, restyle, spanOf, styleForTyping, stylesIn, typeInto, type StyledText } from '@/features/editor/typing';
import type { StyleInfo } from '@/pdf/text/model';

const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
/** Original text; `|` separates letters that a single glyph draws. */
const from = (letters: string[], style: (i: number) => number = () => 0, styles = [look()]): StyledText => ({ chars: letters.map((text, i) => ({ text, style: style(i), from: i })), styles });
const word = (text: string): StyledText => from([...text]);
const kept = (text: StyledText): (number | undefined)[] => text.chars.map((char) => char.from);

describe('the text of a text field', () => {
  it('has everything that can be read, but no soft hyphens', () => {
    const text = from(['e', 'ffi', '\u00ad', 'x', ' ']);
    expect(plainText(text.chars)).toBe('effix ');
    expect(lengthOf(text.chars)).toBe(6);
  });
});

describe('typing', () => {
  it('keeps every letter that was there', () => {
    const { text, caret } = typeInto(word('Price: 10'), 'Price: 910', 8);
    expect(plainText(text.chars)).toBe('Price: 910');
    expect(kept(text)).toEqual([0, 1, 2, 3, 4, 5, 6, undefined, 7, 8]);
    expect(caret).toBe(8);
  });

  it('knows which of several equal letters is new', () => {
    // "aa" becomes "aaa" with the caret after the second letter: that one is new.
    expect(kept(typeInto(word('aa'), 'aaa', 2).text)).toEqual([0, undefined, 1]);
    expect(kept(typeInto(word('aa'), 'aaa', 1).text)).toEqual([undefined, 0, 1]);
    expect(kept(typeInto(word('aa'), 'aaa', 3).text)).toEqual([0, 1, undefined]);
  });

  it('deletes and replaces', () => {
    expect(kept(typeInto(word('abcd'), 'acd', 1).text)).toEqual([0, 2, 3]);
    const replaced = typeInto(word('abcd'), 'aXYd', 3).text;
    expect(plainText(replaced.chars)).toBe('aXYd');
    expect(kept(replaced)).toEqual([0, undefined, undefined, 3]);
  });

  it('divides letters that shared a glyph', () => {
    const text = typeInto(from(['o', 'ffi', 'ce']), 'offce', 3).text;
    expect(text.chars).toEqual([{ text: 'o', style: 0, from: 0 }, { text: 'f', style: 0 }, { text: 'f', style: 0 }, { text: 'ce', style: 0, from: 2 }]);
    // Typing next to them leaves them alone.
    expect(kept(typeInto(from(['o', 'ffi', 'ce']), 'offxice', 4).text)).toEqual([0, undefined, undefined, undefined, undefined, 2]);
    expect(kept(typeInto(from(['o', 'ffi', 'ce']), 'offixce', 5).text)).toEqual([0, 1, undefined, 2]);
  });

  it('does not take characters apart that consist of several units', () => {
    const { text } = typeInto(word('a😀b'), 'a😁b', 3);
    expect(text.chars.map((char) => char.text)).toEqual(['a', '😁', 'b']);
    expect(replaceText(word('ab'), 1, 1, 'e\u0301👩‍👧').chars.map((char) => char.text)).toEqual(['a', 'e\u0301', '👩‍👧', 'b']);
  });

  it('removes soft hyphens only together with the letters around them', () => {
    const text = from(['e', 'x', '\u00ad', 'a', 'm']);
    expect(kept(typeInto(text, 'exXam', 3).text)).toContain(2);
    expect(kept(typeInto(text, 'em', 1).text)).toEqual([0, 4]);
  });

  it('turns pasted text into plain lines', () => {
    expect(plainText(replaceText(word('ab'), 1, 1, '1\r\n2\t3\u0000').chars)).toBe('a1\n2    3b');
  });

  it('continues in the style of the letter before', () => {
    const text = from([...'ab cd'], (i) => (i < 2 ? 1 : 0), [look(), look({ size: 20 })]);
    expect(typeInto(text, 'abX cd', 3).text.chars[2]!.style).toBe(1);
    expect(typeInto(text, 'Xab cd', 1).text.chars[0]!.style).toBe(1);
    // Replaced letters pass on their own style.
    expect(typeInto(text, 'abXcd', 3).text.chars[2]!.style).toBe(0);
    expect(typeInto(text, 'abX cd', 3, 0).text.chars[2]!.style).toBe(0);
  });

  it('starts a line in the style of that line', () => {
    const text = from([...'a\nb'], (i) => (i === 2 ? 1 : 0), [look(), look({ size: 20 })]);
    expect(styleForTyping(text, 2)).toBe(1);
    expect(styleForTyping(text, 1)).toBe(0);
    expect(styleForTyping({ chars: [], styles: [look()] }, 0)).toBe(0);
  });

  it('keeps the style of a text that was deleted completely', () => {
    const text = from([...'ab'], () => 1, [look(), look({ size: 20 })]);
    const empty = typeInto(text, '', 0).text;
    expect(empty.chars).toEqual([]);
    expect(typeInto(empty, 'x', 1).text.styles[typeInto(empty, 'x', 1).text.chars[0]!.style]!.size).toBe(20);
  });
});

describe('formatting', () => {
  it('changes the style of a part of the text', () => {
    const text = restyle(word('abcd'), 1, 3, () => ({ color: '#ff0000' }));
    expect(text.chars.map((char) => text.styles[char.style]!.color)).toEqual(['#000000', '#ff0000', '#ff0000', '#000000']);
    expect(text.styles[1]).toMatchObject({ base: 0, size: 10 });
    expect(kept(text)).toEqual([0, 1, 2, 3]);
  });

  it('uses the same style again, and the original one after a change was taken back', () => {
    const red = restyle(word('abcd'), 0, 1, () => ({ color: '#ff0000' }));
    const more = restyle(red, 2, 3, () => ({ color: '#ff0000' }));
    expect(more.styles).toHaveLength(2);
    expect(restyle(more, 0, 4, () => ({ color: '#000000' })).chars.map((char) => char.style)).toEqual([0, 0, 0, 0]);
  });

  it('can depend on the style that is there', () => {
    const text = from([...'ab'], (i) => i, [look({ size: 10 }), look({ size: 20 })]);
    const bigger = restyle(text, 0, 2, (style) => ({ size: style.size * 2 }));
    expect(bigger.chars.map((char) => bigger.styles[char.style]!.size)).toEqual([20, 40]);
    expect(bigger.styles.slice(2).map((style) => style.base)).toEqual([0, 1]);
  });

  it('keeps pointing to the style that the document has', () => {
    const twice = restyle(restyle(word('ab'), 0, 2, () => ({ size: 12 })), 0, 2, () => ({ size: 14 }));
    expect(twice.styles[twice.chars[0]!.style]).toMatchObject({ size: 14, base: 0 });
  });

  it('removes properties that are switched off', () => {
    const line = { offset: -1, thickness: 0.5, color: '#000000' };
    const text = from(['a'], () => 0, [look({ underline: line })]);
    const without = restyle(text, 0, 1, () => ({ underline: undefined }));
    expect('underline' in without.styles[without.chars[0]!.style]!).toBe(false);
  });

  it('tells which styles a selection has', () => {
    const text = from([...'abcd'], (i) => i % 2, [look(), look({ size: 20 })]);
    expect(stylesIn(text, 0, 4).sort()).toEqual([0, 1]);
    expect(stylesIn(text, 1, 2)).toEqual([1]);
    expect(stylesIn(text, 2, 2)).toEqual([1]);
  });

  it('finds the characters of a selection', () => {
    const { chars } = from(['o', 'ffi', '\u00ad', 'x']);
    expect(spanOf(chars, 1, 4)).toEqual([1, 2]);
    expect(spanOf(chars, 2, 5)).toEqual([1, 4]);
    expect(spanOf(chars, 4, 5)).toEqual([3, 4]);
    expect(spanOf(chars, 0, 5)).toEqual([0, 4]);
  });
});
