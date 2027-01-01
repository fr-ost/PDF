/** Which lines are highlighted when someone drags over text. */
import { describe, expect, it } from 'vitest';
import type { Area } from '@/pdf/engines/annotations';
import { markFrom } from '@/features/editor/markup';
import { showBlock, type PageModel } from '@/features/editor/shownText';
import { FontBook } from '@/pdf/text/metrics';
import type { BlockInfo, FontInfo } from '@/pdf/text/model';

const font: FontInfo = { id: 'F1', family: 'F1', bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map([...'abcdefghij '].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: false };
const book = new FontBook();
book.add([font]);

/** Lines of ten letters, 5 points each, with their baselines at the given heights on a page of 600 × 800 points. */
const block = (id: string, x: number, ...baselines: number[]): BlockInfo => ({
  id, cos: 1, sin: 0, align: 'left', left: x, right: x + 50, open: false, leading: 12, space: 0.5, editable: true,
  styles: [{ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0 }],
  chars: baselines.flatMap(() => [...'abcdefghij'].map((text, i) => ({ text, s: x + i * 5, width: 5, style: 0 }))),
  lines: baselines.map((y, i) => ({ t: 800 - y, s0: x, s1: x + 50, from: i * 10, to: (i + 1) * 10, end: i < baselines.length - 1 ? ('hyphen' as const) : ('break' as const) })),
});
const blocks = [block('a', 100, 100, 112), block('b', 300, 100, 112), block('c', 100, 200)];
const page: PageModel = { index: 0, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page(['F1']), text: { box: [0, 0, 600, 800], blocks, images: [], fonts: ['F1'], newFonts: [], fields: [], notes: [], isScan: false } };
const texts = blocks.map((info) => showBlock(page, info));
const rounded = (areas: Area[]): number[][] => areas.map(({ x, y, w, h }) => [x, y, w, h].map((v) => Math.round(v * 100) / 100));
const areas = (from: [number, number], to: [number, number]): number[][] => rounded(markFrom(texts, from)!.to(to));

describe('dragging over text', () => {
  it('covers the letters between both points', () => {
    expect(areas([110, 97], [130, 97])).toEqual([[110, 92, 20, 10]]);
    expect(areas([130, 97], [110, 97])).toEqual([[110, 92, 20, 10]]);
  });

  it('covers whole lines in between', () => {
    expect(areas([130, 97], [120, 109])).toEqual([[130, 92, 20, 10], [100, 104, 20, 10]]);
  });

  it('goes on to the next text of the same column, not of another one', () => {
    expect(areas([130, 109], [120, 197])).toEqual([[130, 104, 20, 10], [100, 192, 20, 10]]);
    expect(areas([120, 197], [130, 109])).toEqual([[130, 104, 20, 10], [100, 192, 20, 10]]);
  });

  it('does not cover anything twice', () => {
    const tight = [showBlock(page, block('d', 100, 100, 108))];
    expect(markFrom(tight, [100, 97])!.to([150, 107]).map(({ y, h }) => [y, h])).toEqual([[92, 9], [101, 9]]);
  });

  it('needs text at its beginning', () => {
    expect(markFrom(texts, [110, 150])).toBeUndefined();
    expect(markFrom(texts, [98, 97])).toBeDefined();
  });

  it('follows the pointer into the margin', () => {
    expect(areas([110, 97], [20, 111])).toEqual([[110, 92, 40, 10]]);
    expect(areas([110, 97], [500, 60])).toEqual([[110, 92, 40, 10]]);
  });

  it('begins with nothing, and a click means the word', () => {
    expect(areas([120, 197], [120, 197])).toEqual([]);
    expect(rounded(markFrom(texts, [120, 197])!.word())).toEqual([[100, 192, 50, 10]]);
  });
});
