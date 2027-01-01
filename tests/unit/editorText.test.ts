/** How a text looks at a given moment: where its letters are on the displayed page and what draws them. */
import { describe, expect, it } from 'vitest';
import { decorationsOf, runsOf, segmentsOf, showAdded, showBlock, type PageModel } from '@/features/editor/shownText';
import { applyMatrix } from '@/pdf/matrix';
import type { TextObject } from '@/pdf/engines/annotations';
import { FontBook } from '@/pdf/text/metrics';
import type { BlockInfo, FontInfo, StyleInfo } from '@/pdf/text/model';
import { original } from '../helpers/editing';

const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
const font = (id: string, letters: string, extra: Partial<FontInfo> = {}): FontInfo => ({
  id, family: id, bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map([...letters].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: false, ...extra,
});
const book = new FontBook();
book.add([font('F1', 'abc '), font('arimo-regular', 'abcdé ', { family: 'Arimo', bundled: true, ascent: 0.9 })]);

/** "ab ca" on two lines, with its baseline at (100, 700) of an upright page of 600 × 800 points. */
const block = (extra: Partial<BlockInfo> = {}): BlockInfo => ({
  id: 'b1', cos: 1, sin: 0, align: 'left', left: 100, right: 130, open: false, leading: 12, styles: [look()], space: 0.5, editable: true,
  chars: [...'ab ca'].map((text, i) => ({ text, s: 100 + (i % 3) * 5, width: 5, style: 0 })),
  lines: [{ t: 700, s0: 100, s1: 110, from: 0, to: 3, end: 'wrap' }, { t: 688, s0: 100, s1: 110, from: 3, to: 5, end: 'break' }],
  ...extra,
});
const page = (blocks: BlockInfo[], toView: PageModel['toView'] = [1, 0, 0, -1, 0, 800]): PageModel => ({
  index: 0, width: 600, height: 800, toView, fonts: book.page(['F1']),
  text: { box: [0, 0, 600, 800], blocks, images: [], fonts: ['F1'], newFonts: [], fields: [], notes: [], isScan: false },
});

describe('a text of the document', () => {
  it('is where it was', () => {
    const shown = showBlock(page([block()]), block());
    expect(shown.placement.s).toEqual([100, 105, 110, 100, 105]);
    expect(applyMatrix(shown.matrix, 100, 700)).toEqual([100, 100]);
    expect(shown.layout.frame).toEqual({ s0: 100, s1: 110, top: 708, bottom: 686 });
  });

  it('moves in points of the page, whichever way that is turned', () => {
    const upright = showBlock(page([block()]), block(), { id: 'b1', dx: 10, dy: 20 });
    expect(applyMatrix(upright.matrix, 100, 700)).toEqual([110, 80]);
    const turned = showBlock(page([block()], [0, 1, 1, 0, 0, 0]), block(), { id: 'b1', dx: 10, dy: 20 });
    expect(applyMatrix(turned.matrix, 100, 700)).toEqual([720, 110]);
  });

  it('can run in any direction', () => {
    const up = block({ cos: 0, sin: 1 });
    // One point along the line is one point up.
    const { matrix } = showBlock(page([up]), up);
    const [from, to] = [applyMatrix(matrix, 0, 0), applyMatrix(matrix, 1, 0)];
    expect([to[0] - from[0], to[1] - from[1]]).toEqual([0, -1]);
  });

  it('shows what was typed', () => {
    const edit = { ...original(block()), chars: [...original(block()).chars, { text: 'c', style: 0 }] };
    const shown = showBlock(page([block()]), block(), { id: 'b1', edit });
    expect(shown.placement.s.at(-1)).toBe(110);
    expect(shown.align).toBe('left');
  });
});

describe('an added text', () => {
  const added = (text: string, extra: Partial<TextObject> = {}): TextObject => ({
    id: 't', page: 0, type: 'text', x: 50, y: 60, opacity: 1, align: 'left', styles: [look({ font: 'arimo-regular' })], chars: [...text].map((c) => ({ text: c, style: 0 })), ...extra,
  });

  it('hangs from its top left corner', () => {
    const shown = showAdded(added('ab'), book.page([]));
    const { frame } = shown.layout;
    expect(applyMatrix(shown.matrix, frame.s0, frame.top)).toEqual([50, 60]);
    expect(applyMatrix(shown.matrix, frame.s1, frame.bottom)).toEqual([60, 71]);
  });

  it('knows how wide it was made', () => {
    expect(showAdded(added('ab a', { width: 12 }), book.page([])).layout.lineCount).toBe(2);
    expect(showAdded(added('ab', { width: 80 }), book.page([])).column).toEqual({ s0: 0, s1: 80 });
    expect(showAdded(added('ab'), book.page([])).column).toEqual({ s0: 0, s1: 10 });
  });
});

describe('the letters of a text', () => {
  const typed = (text: string, styles = [look()], style: (i: number) => number = () => 0): ReturnType<typeof showBlock> =>
    showBlock(page([block({ right: 1000 })]), block({ right: 1000 }), { id: 'b1', edit: { chars: [...text].map((c, i) => ({ text: c, style: style(i) })), styles } });

  it('come from the font that has them', () => {
    const runs = runsOf(typed('abéc'));
    expect(runs.map((run) => [run.font, run.letters.map(({ text }) => text).join('')])).toEqual([['F1', 'ab'], ['arimo-regular', 'é'], ['F1', 'c']]);
  });

  it('are grouped by their look', () => {
    const runs = runsOf(typed('abc', [look(), look({ size: 20, rise: 4 })], (i) => (i === 1 ? 1 : 0)));
    expect(runs.map(({ t, style }) => [t, style.size])).toEqual([[700, 10], [704, 20], [700, 10]]);
  });

  it('include those that no font has', () => {
    expect(runsOf(typed('a漢b')).map((run) => run.font)).toEqual(['F1', undefined, 'F1']);
  });

  it('do not include spaces and line ends', () => {
    expect(runsOf(typed('a b\nc')).flatMap((run) => run.letters.map(({ text }) => text))).toEqual(['a', 'b', 'c']);
  });

  it('are joined where they follow each other', () => {
    const [run] = runsOf(typed('ab ca'));
    expect(segmentsOf(run!, book)).toEqual([{ text: 'ab', s: 100 }, { text: 'ca', s: 115 }]);
  });
});

describe('underlines', () => {
  const line = { offset: -1, thickness: 0.5, color: '#ff0000' };

  it('run through letters of the same look', () => {
    const styles = [look(), look({ underline: line }), look({ underline: line, strike: { ...line, offset: 3 }, color: '#0000ff' })];
    const shown = showBlock(page([block({ right: 1000 })]), block({ right: 1000 }), { id: 'b1', edit: { chars: [...'abcab'].map((text, i) => ({ text, style: [0, 1, 1, 2, 0][i]! })), styles } });
    expect(decorationsOf(shown).map(({ s0, s1, t, line: { offset } }) => [s0, s1, t, offset])).toEqual([[105, 120, 700, -1], [115, 120, 700, 3]]);
  });

  it('end where a line ends', () => {
    const edit = { chars: [...'ab\nc '].map((text) => ({ text, style: 0 })), styles: [look({ underline: line })] };
    const shown = showBlock(page([block({ right: 1000 })]), block({ right: 1000 }), { id: 'b1', edit });
    expect(decorationsOf(shown).map(({ s0, s1 }) => [s0, s1])).toEqual([[100, 110], [100, 105]]);
  });
});
