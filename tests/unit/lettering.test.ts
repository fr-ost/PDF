/** Words that are drawn with the fonts of the computer because no other font has their letters. */
import { describe, expect, it } from 'vitest';
import { lookOf } from '@/features/editor/lettering';
import { FontBook } from '@/pdf/text/metrics';
import type { FontInfo, StyleInfo } from '@/pdf/text/model';
import { breakLines } from '@/utils/letterPicture';

describe('lines of drawn letters', () => {
  /** Every letter is as wide as every other one. */
  const lines = (text: string, room: number): string[] => breakLines(text, (line) => [...line].length, room);

  it('are as long as the room allows', () => {
    expect(lines('আমার সোনার বাংলা', 100)).toEqual(['আমার সোনার বাংলা']);
    expect(lines('one two three four', 9)).toEqual(['one two', 'three', 'four']);
    expect(lines('one two three four', Infinity)).toEqual(['one two three four']);
  });

  it('end where the text has line ends', () => {
    expect(lines('one\n\ntwo three', 5)).toEqual(['one', '', 'two', 'three']);
  });

  it('keep words and what belongs to them together', () => {
    expect(lines('so (well), “yes”!', 7)).toEqual(['so', '(well),', '“yes”!']);
    expect(lines('incomprehensible word', 5)).toEqual(['incomprehensible', 'word']);
  });

  it('can end between words without spaces', () => {
    const text = '我们今天去北京大学学习汉语';
    const all = lines(text, 6);
    expect(all.join('')).toBe(text);
    expect(all.length).toBeGreaterThan(2);
    for (const line of all) expect([...line].length).toBeLessThanOrEqual(6);
  });
});

describe('the look of drawn letters', () => {
  const style = (extra: Partial<StyleInfo>): StyleInfo => ({ font: 'F1', size: 11, color: '#102030', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
  const font = (id: string, extra: Partial<FontInfo>): FontInfo => ({ id, family: id, bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map(), substitute: 'arimo-regular', isClose: false, ...extra });
  const book = new FontBook();
  book.add([font('F1', {}), font('serif', { serif: true, bold: true }), font('mono', { mono: true, italic: true })]);
  const fonts = book.page([]);

  it('is that of the text around them', () => {
    expect(lookOf(style({}), fonts)).toEqual({ font: 'Helvetica', bold: false, italic: false, size: 11, color: '#102030' });
    expect(lookOf(style({ font: 'serif' }), fonts)).toMatchObject({ font: 'Times', bold: true, italic: false });
    expect(lookOf(style({ font: 'mono' }), fonts)).toMatchObject({ font: 'Courier', bold: false, italic: true });
    expect(lookOf(style({ heavy: true, slant: 0.2 }), fonts)).toMatchObject({ bold: true, italic: true });
  });
});
