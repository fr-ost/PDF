/** Where the letters of an answer go inside its field. */
import { describe, expect, it } from 'vitest';
import { answerSize, layoutAnswer, type AnswerFont } from '@/pdf/forms/layout';
import type { FieldLook, FormField } from '@/pdf/forms/model';

/** Every letter is half as wide as it is high. */
const font: AnswerFont = { width: (text) => 0.5 * text.length, ascent: 0.9, descent: -0.2 };
const field = (extra: Partial<FormField> = {}): FormField => ({ name: 'f', label: 'f', kind: 'text', value: [], pages: [0], isReadOnly: false, isRequired: false, ...extra });
const look = (extra: Partial<FieldLook> = {}): FieldLook => ({ font: 'arimo-regular', size: 10, color: '#000000', align: 'left', border: 1, ...extra });
const place = (of: Partial<FormField>, like: Partial<FieldLook>, width: number, height: number, ...value: string[]): ReturnType<typeof layoutAnswer> => layoutAnswer(field(of), look(like), width, height, value, font);

describe('one line', () => {
  it('is in the middle and keeps a distance from the frame', () => {
    const { lines, size } = place({}, {}, 100, 20, 'abcd');
    expect(size).toBe(10);
    expect(lines).toEqual([{ text: 'abcd', x: 2, y: 6.5 }]);
    expect(place({}, { border: 3 }, 100, 20, 'abcd').lines[0]!.x).toBe(6);
    expect(place({}, { align: 'right' }, 100, 20, 'abcd').lines[0]!.x).toBe(78);
    expect(place({}, { align: 'center' }, 100, 20, 'abcd').lines[0]!.x).toBe(40);
    // What does not fit is cut off at its end.
    expect(place({}, { align: 'right' }, 20, 20, 'abcdefgh').lines[0]!.x).toBe(2);
  });

  it('has no line breaks', () => {
    expect(place({}, {}, 100, 20, 'one\ntwo').lines.map(({ text }) => text)).toEqual(['one two']);
    expect(place({}, {}, 100, 20).lines).toEqual([]);
    expect(place({}, {}, 100, 20, 'a\tb\u0007').lines[0]!.text).toBe('a    b');
  });

  it('is as large as the field allows', () => {
    const size = (width: number, height: number, text: string, of: Partial<FormField> = {}): number => answerSize(field(of), look({ size: 0 }), width, height, text, font);
    // The numbers are Acrobat's.
    expect(size(290, 37.4, 'Hello')).toBeCloseTo(26.26, 1);
    expect(size(137, 12.1, ' ')).toBeCloseTo(7.49, 1);
    expect(size(44, 37.4, 'Hello')).toBeCloseTo(16);
    expect(size(100, 100, 'x'.repeat(1000))).toBe(4);
    expect(size(100, 20, 'ab', { isComb: true, maxLength: 20 })).toBeCloseTo(10);
  });

  it('hides passwords', () => {
    expect(place({ isPassword: true }, {}, 100, 20, 'geheim').lines[0]!.text).toBe('******');
  });
});

describe('cells', () => {
  it('have a letter each, in their middle', () => {
    const comb = { isComb: true, maxLength: 5 };
    expect(place(comb, {}, 100, 20, 'abc').lines.map(({ text, x }) => [text, x])).toEqual([['a', 7.5], ['b', 27.5], ['c', 47.5]]);
    expect(place(comb, { align: 'right' }, 100, 20, 'abc').lines.map(({ x }) => x)).toEqual([47.5, 67.5, 87.5]);
    expect(place(comb, {}, 100, 20, 'abcdefg').lines).toHaveLength(5);
    expect(place(comb, {}, 100, 20, 'a👍b').lines.map(({ text }) => text)).toEqual(['a', '👍', 'b']);
  });
});

describe('several lines', () => {
  it('begin at the top and wrap between words', () => {
    const { lines } = place({ isMultiline: true }, {}, 54, 100, 'one two three\n\nfour');
    expect(lines.map(({ text }) => text)).toEqual(['one two', 'three', '', 'four']);
    // From the frame to the first baseline, and from one to the next.
    expect(lines[0]!.y).toBeCloseTo(100 - 2 - 9.25);
    expect(lines[0]!.y - lines[1]!.y).toBeCloseTo(11.5);
    expect(place({ isMultiline: true }, { align: 'right' }, 54, 100, 'one two three').lines.map(({ x }) => x)).toEqual([17, 27]);
  });

  it('wrap inside words that are longer than a line', () => {
    expect(place({ isMultiline: true }, {}, 54, 100, 'a abcdefghijklmnop b').lines.map(({ text }) => text)).toEqual(['a', 'abcdefghij', 'klmnop b']);
  });

  it('get smaller until they fit', () => {
    const size = (text: string): number => answerSize(field({ isMultiline: true }), look({ size: 0 }), 104, 34, text, font);
    expect(size('short')).toBe(12);
    // Two lines fit at 12, three only at 8.5.
    expect(size('a\nb')).toBe(12);
    expect(size('a\nb\nc')).toBe(8.5);
    expect(size('a\n'.repeat(50))).toBe(4);
  });
});

describe('choices', () => {
  const options = ['de', 'fr', 'es', 'it', 'pt'].map((value) => ({ value, label: `Name of ${value}` }));

  it('show what people read', () => {
    expect(place({ kind: 'choice', options }, {}, 100, 20, 'fr').lines.map(({ text }) => text)).toEqual(['Name of fr']);
    expect(place({ kind: 'choice', options, isEditable: true }, {}, 100, 20, 'my own').lines[0]!.text).toBe('my own');
  });

  it('are marked in a list, which shows the first of them', () => {
    const list = { kind: 'choice', options, isList: true, isMultiple: true } as const;
    const all = place(list, {}, 100, 100, 'fr', 'it');
    expect(all.lines.map(({ text }) => text)).toEqual(options.map(({ label }) => label));
    expect(all.marked).toEqual([[1, 76, 98, 11.5], [1, 53, 98, 11.5]]);
    const small = place(list, {}, 100, 25, 'it');
    expect(small.lines.map(({ text }) => text)).toEqual(['Name of it', 'Name of pt']);
    expect(place(list, {}, 100, 25).lines.map(({ text }) => text)).toEqual(['Name of de', 'Name of fr']);
    expect(place(list, { size: 0 }, 100, 25).size).toBe(12);
    // The last one is cut off, but someone can see that there are more.
    expect(place(list, {}, 100, 30).lines.map(({ text }) => text)).toEqual(['Name of de', 'Name of fr', 'Name of es']);
  });
});
