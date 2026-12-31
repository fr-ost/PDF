/** Where the caret and the selection are in a laid out text, and what a click or a key does to them. */
import { describe, expect, it } from 'vitest';
import { TextLayout, paragraphAt, wordAt } from '@/features/editor/textLayout';
import type { StyleInfo } from '@/pdf/text/model';
import { layoutAdded } from '@/pdf/text/addedText';

const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
const extent = (): { ascent: number; descent: number } => ({ ascent: 0.8, descent: -0.2 });
/** Every letter is half an em wide: 5 points at 10 points. */
const metrics = { measure: (_: string, text: string): number => 0.5 * text.length, extent };

function layout(text: string | string[], width?: number, styles = [look()], style: (i: number) => number = () => 0, align: 'left' | 'right' = 'left'): TextLayout {
  const chars = [...text].map((char, i) => ({ text: char, style: style(i) }));
  return new TextLayout({ chars, styles }, layoutAdded({ chars, styles, align, ...(width !== undefined && { width }) }, metrics).placement, extent);
}

describe('the caret', () => {
  it('stands between the letters', () => {
    const text = layout('abc');
    expect([0, 1, 3].map((offset) => text.caret({ offset }))).toEqual([
      { s: 0, line: 0, top: 8, bottom: -2 },
      { s: 5, line: 0, top: 8, bottom: -2 },
      { s: 15, line: 0, top: 8, bottom: -2 },
    ]);
  });

  it('is as high as the letters it follows', () => {
    const text = layout('ab', undefined, [look(), look({ size: 20, rise: 3 })], (i) => i);
    expect(text.caret({ offset: 1 })).toMatchObject({ top: 8, bottom: -2 });
    expect(text.caret({ offset: 2 })).toMatchObject({ top: 19, bottom: -1 });
  });

  it('is at the beginning of the next line behind a space that wraps', () => {
    const text = layout('one two', 20);
    expect(text.lineCount).toBe(2);
    expect(text.caret({ offset: 3 })).toMatchObject({ s: 15, line: 0 });
    expect(text.caret({ offset: 4 })).toMatchObject({ s: 0, line: 1 });
  });

  it('can be at both ends of a break inside a word', () => {
    const text = layout('abcdef', 15);
    expect(text.caret({ offset: 3 })).toMatchObject({ s: 0, line: 1 });
    expect(text.caret({ offset: 3, isLineEnd: true })).toMatchObject({ s: 15, line: 0 });
  });

  it('goes into a glyph that stands for several letters', () => {
    const text = layout(['o', 'ffi', 'x']);
    expect(text.caret({ offset: 2 }).s).toBeCloseTo(10);
    expect(text.caret({ offset: 4 }).s).toBeCloseTo(20);
  });

  it('is on the empty line after a line end', () => {
    const text = layout('ab\n');
    expect(text.caret({ offset: 2 })).toMatchObject({ s: 10, line: 0 });
    expect(text.caret({ offset: 3 })).toMatchObject({ s: 0, line: 1 });
    expect(layout('').caret({ offset: 0 })).toEqual({ s: 0, line: 0, top: 8, bottom: -2 });
  });
});

describe('a click', () => {
  it('puts the caret at the nearest gap', () => {
    const text = layout('abc');
    expect([-5, 2, 3, 12, 13, 99].map((s) => text.hit(s, 2).offset)).toEqual([0, 0, 1, 2, 3, 3]);
    expect(layout(['o', 'ffi', 'x']).hit(14, 2).offset).toBe(3);
  });

  it('finds the line, also above the first and below the last one', () => {
    const text = layout('one two three', 35);
    expect(text.lineCount).toBe(2);
    expect([100, 0, -6, -12, -100].map((t) => text.hit(0, t).offset)).toEqual([0, 0, 8, 8, 8]);
  });

  it('at the right of a line stays on that line', () => {
    const wrapped = layout('one two', 20);
    expect(wrapped.hit(99, 0)).toEqual({ offset: 3 });
    const divided = layout('abcdef', 15);
    expect(divided.hit(99, 0)).toEqual({ offset: 3, isLineEnd: true });
    expect(divided.hit(99, -12)).toEqual({ offset: 6 });
    expect(layout('ab\ncd').hit(99, 0)).toEqual({ offset: 2 });
  });

  it('can be behind spaces at the end of the text', () => {
    expect(layout('ab  ').hit(99, 0)).toEqual({ offset: 4 });
  });
});

describe('keys', () => {
  it('go up and down in a straight line', () => {
    const text = layout('abcdef\nab\nabcdef');
    const down = text.vertical({ offset: 5 }, 1, 25);
    expect(down).toEqual({ offset: 9 });
    expect(text.vertical(down, 1, 25)).toEqual({ offset: 15 });
    expect(text.vertical({ offset: 5 }, -1, 25)).toEqual({ offset: 0 });
    expect(text.vertical({ offset: 12 }, 1, 25)).toEqual({ offset: 16 });
  });

  it('go to both ends of a line', () => {
    const text = layout('one two', 20);
    expect(text.lineEdge({ offset: 1 }, 'end')).toEqual({ offset: 3 });
    expect(text.lineEdge({ offset: 6 }, 'start')).toEqual({ offset: 4 });
    expect(text.lineEdge({ offset: 5 }, 'end')).toEqual({ offset: 7 });
    expect(layout('abcdef', 15).lineEdge({ offset: 1 }, 'end')).toEqual({ offset: 3, isLineEnd: true });
  });
});

describe('a selection', () => {
  it('covers a box on every line', () => {
    const text = layout('one two', 20);
    expect(text.boxes(1, 6)).toEqual([
      { s0: 5, s1: 20, top: 8, bottom: -2 },
      { s0: 0, s1: 10, top: -4, bottom: -14 },
    ]);
    expect(text.boxes(2, 2)).toEqual([]);
  });

  it('shows line ends', () => {
    const [first] = layout('ab\n\ncd').boxes(0, 3);
    expect(first!.s1).toBeGreaterThan(10);
    expect(layout('ab\n\ncd').boxes(0, 4)).toHaveLength(2);
  });

  it('starts inside a glyph that stands for several letters', () => {
    expect(layout(['ffi']).boxes(1, 2)).toEqual([{ s0: 5, s1: 10, top: 8, bottom: -2 }]);
  });
});

describe('the frame of a text', () => {
  it('goes around all lines', () => {
    expect(layout('one two', 20).frame).toEqual({ s0: 0, s1: 15, top: 8, bottom: -14 });
    expect(layout('ab', 40, undefined, undefined, 'right').frame).toMatchObject({ s0: 30, s1: 40 });
  });

  it('has a width even without text', () => {
    const { frame } = layout('');
    expect(frame.s1 - frame.s0).toBeGreaterThanOrEqual(0);
    expect(frame.top - frame.bottom).toBe(10);
  });
});

describe('words and paragraphs', () => {
  it('are found around an offset', () => {
    expect(wordAt('Hello big world', 7)).toEqual([6, 9]);
    expect(wordAt('Hello big world', 9)).toEqual([6, 9]);
    expect(wordAt('Hello big world', 0)).toEqual([0, 5]);
    expect(wordAt('Total: €10,50.', 8)).toEqual([8, 13]);
    expect(wordAt('a  b', 2)).toEqual([1, 3]);
    expect(wordAt('', 0)).toEqual([0, 0]);
    expect(paragraphAt('one\ntwo three\nfour', 6)).toEqual([4, 13]);
    expect(paragraphAt('one', 3)).toEqual([0, 3]);
  });
});
