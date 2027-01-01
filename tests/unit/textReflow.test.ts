import { describe, expect, it } from 'vitest';
import { describeBlock } from '@/pdf/text/describe';
import { layoutText } from '@/pdf/text/layout';
import type { BlockEdit, BlockInfo } from '@/pdf/text/model';
import { reflow, type Placement } from '@/pdf/text/reflow';
import { original, plain, replace } from '../helpers/editing';
import { helvetica, rawPdf } from '../helpers/rawPdf';
import { readContent } from '../helpers/textEngine';
import { LOREM, textWidth, typeset, type TypesetOptions } from '../helpers/typeset';

const PAGE: [number, number, number, number] = [0, 0, 612, 792];
const measure = (_font: string, text: string): number => textWidth(text, 1);

async function blockOf(content: string, index = 0): Promise<BlockInfo> {
  const doc = await rawPdf((c) => [{ content, resources: { Font: { F1: helvetica(c) } } }]);
  return describeBlock(layoutText(await readContent(doc), PAGE)[index]!);
}
const paragraph = async (text: string, options: Partial<TypesetOptions> = {}): Promise<{ block: BlockInfo; lines: string[] }> => {
  const set = typeset(text, { x: 50, y: 700, width: 220, ...options });
  return { block: await blockOf(set.content), lines: set.lines };
};

const run = (block: BlockInfo, edit: BlockEdit): Placement => reflow(block, edit, measure, PAGE);
const rows = (edit: BlockEdit, placement: Placement): string[] => placement.lines.map((line) => plain(edit.chars.slice(line.from, line.to)).replace(/\u00ad$/, '-').trimEnd());
const rowsOf = (edit: BlockEdit, block: BlockInfo): string[] => rows(edit, run(block, edit));
/** What a word processor would do with the text. */
const expected = (text: string, options: Partial<TypesetOptions> = {}): string[] => typeset(text, { x: 50, y: 700, width: 220, ...options }).lines;

describe('unchanged text', () => {
  it.each(['left', 'justify', 'center', 'right'] as const)('stays exactly where it is (%s)', async (align) => {
    const { block, lines } = await paragraph(LOREM, { align });
    const edit = original(block);
    const placement = run(block, edit);
    expect(rows(edit, placement)).toEqual(lines);
    expect(placement.s.every((s, i) => s === block.chars[i]!.s)).toBe(true);
    expect(placement.lines.map((line) => line.t)).toEqual(block.lines.map((line) => line.t));
  });
});

describe('typing into a paragraph', () => {
  it('moves words to the next line only as far as needed', async () => {
    const { block, lines } = await paragraph(LOREM);
    const edit = replace(original(block), 'seven wizards', 'seventy-seven wizards');
    const placement = run(block, edit);
    expect(rows(edit, placement).join(' ')).toBe(lines.join(' ').replace('seven', 'seventy-seven'));
    expect(rows(edit, placement)).toEqual(expected(LOREM.replace('seven wizards', 'seventy-seven wizards')));
    // Lines above the change are untouched.
    expect(placement.s.slice(0, block.lines[0]!.to)).toEqual(block.chars.slice(0, block.lines[0]!.to).map((c) => c.s));
  });

  it('pulls words up when text is removed', async () => {
    const { block } = await paragraph(LOREM);
    const edit = replace(original(block), 'while seven wizards watch from the hill and ', '');
    expect(rows(edit, run(block, edit))).toEqual(expected(LOREM.replace('while seven wizards watch from the hill and ', '')));
  });

  it('pulls words up when the first ones are removed', async () => {
    const { block } = await paragraph(LOREM);
    const edit = replace(original(block), 'The quick brown fox jumps', 'The fox');
    expect(rows(edit, run(block, edit))).toEqual(expected(LOREM.replace('The quick brown fox jumps', 'The fox')));
    const shorter = replace(original(block), 'The quick brown ', '');
    expect(rows(shorter, run(block, shorter))).toEqual(expected(LOREM.replace('The quick brown ', '')));
  });

  it('adds lines below with the same spacing', async () => {
    const { block, lines } = await paragraph(LOREM);
    const edit = replace(original(block), 'wooden box', 'wooden box that nobody ever opened again, not even on the longest night of the year,');
    const placement = run(block, edit);
    expect(placement.lines.length).toBeGreaterThan(lines.length);
    const gaps = placement.lines.slice(1).map((line, i) => placement.lines[i]!.t - line.t);
    for (const gap of gaps) expect(gap).toBeCloseTo(12);
  });

  it('keeps every line that did not change when only one word of equal width does', async () => {
    const { block } = await paragraph(LOREM);
    const edit = replace(original(block), 'wizards', 'wizadrs');
    const placement = run(block, edit);
    edit.chars.forEach((char, i) => {
      if (char.from !== undefined) expect(placement.s[i]).toBeCloseTo(block.chars[char.from]!.s, 6);
    });
  });

  it('spreads justified lines out again', async () => {
    const { block } = await paragraph(LOREM, { align: 'justify' });
    const edit = replace(original(block), 'seven wizards', 'twelve old wizards');
    const placement = run(block, edit);
    for (const line of placement.lines.slice(0, -1)) expect(line.s1).toBeCloseTo(270, 1);
    expect(placement.lines.at(-1)!.s1).toBeLessThan(269);
    expect(rows(edit, placement).join(' ')).toBe(LOREM.replace('seven wizards', 'twelve old wizards'));
  });

  it('keeps an indented first line', async () => {
    const { block } = await paragraph(LOREM, { indent: 15 });
    const edit = replace(original(block), 'The quick', 'A very quick');
    const placement = run(block, edit);
    expect(placement.lines[0]!.s0).toBeCloseTo(65);
    expect(placement.lines[1]!.s0).toBeCloseTo(50);
    expect(rows(edit, placement)).toEqual(expected(LOREM.replace('The quick', 'A very quick'), { indent: 15 }));
  });

  it('starts a new line where the user presses Enter', async () => {
    const { block } = await paragraph(LOREM);
    const edit = replace(original(block), 'wizards watch', 'wizards\nwatch');
    const placement = run(block, edit);
    const broken = rows(edit, placement);
    const at = broken.findIndex((row) => row.startsWith('watch'));
    expect(broken[at - 1]).toMatch(/wizards$/);
    expect(placement.lines[at - 1]!.end).toBe('break');
    expect(placement.lines[at]!.s0).toBeCloseTo(50);
  });

  it('wraps the rest of a line again after Enter', async () => {
    const { block } = await paragraph(LOREM);
    const edit = original(block);
    edit.chars[LOREM.indexOf(' watch')] = { text: '\n', style: 0 };
    expect(rowsOf(edit, block)).toEqual([...expected(LOREM.slice(0, LOREM.indexOf(' watch'))), ...expected(LOREM.slice(LOREM.indexOf('watch')))]);
  });

  it('breaks a word that is wider than the column', async () => {
    const { block } = await paragraph(LOREM);
    const word = 'x'.repeat(90);
    const edit = replace(original(block), 'wizards', word);
    const placement = run(block, edit);
    for (const line of placement.lines) expect(line.s1).toBeLessThanOrEqual(270.5);
    expect(rows(edit, placement).join('').replace(/[^x]/g, '').length).toBeGreaterThanOrEqual(90);
  });

  it('breaks Thai lines between words, which have no spaces between them', async () => {
    const words = ['ภาษา', 'ไทย', 'เป็น', 'ภาษา', 'ที่', 'มี', 'ระดับ', 'เสียง', 'ของ', 'คำ', 'แน่นอน', 'และ', 'เป็น', 'ภาษา', 'ราชการ', 'ของ', 'ประเทศ', 'ไทย'];
    const widthOf = (text: string): number => [...text].filter((c) => !/\p{M}/u.test(c)).length * 6;
    const wrapped = (list: string[]): string[] => list.reduce<string[]>((rows, word) => (widthOf(rows.at(-1)! + word) <= 90 ? [...rows.slice(0, -1), rows.at(-1)! + word] : [...rows, word]), ['']);
    const lines = wrapped(words);
    const { styles } = await blockOf('BT /F1 10 Tf 50 700 Td (x) Tj ET');
    const block: BlockInfo = {
      id: 't', cos: 1, sin: 0, align: 'left', left: 50, right: 140, open: false, leading: 15, styles, space: 0.27, editable: true,
      chars: lines.flatMap((line) => [...line].map((text, i) => ({ text, s: 50 + widthOf([...line].slice(0, i).join('')), width: widthOf(text), style: 0 }))),
      lines: lines.map((line, i) => ({ t: 700 - i * 15, s0: 50, s1: 50 + widthOf(line), from: lines.slice(0, i).join('').length, to: lines.slice(0, i + 1).join('').length, end: i < lines.length - 1 ? 'hyphen' : 'break' })),
    };
    const edit = replace(original(block), 'เป็นภาษาที่', '');
    expect(rowsOf(edit, block)).toEqual(wrapped([...words.slice(0, 2), ...words.slice(5)]));
  });

  it('drops the hyphen when a divided word is joined again', async () => {
    const lines = ['The committee has not yet made its recom-', 'mendation about the bridge, and the', 'experts expect that it will take', 'another month.'];
    const block = await blockOf(lines.map((row, i) => `BT /F1 10 Tf 50 ${700 - i * 12} Td (${row}) Tj ET`).join('\n'));
    const same = original(block);
    expect(rows(same, run(block, same))).toEqual(lines);
    const edit = replace(same, 'has not yet made', 'made');
    const placement = run(block, edit);
    expect(rows(edit, placement)[0]).toMatch(/^The committee made its recom\u00admendation/);
    const hyphen = edit.chars.findIndex((c) => c.text === '\u00ad');
    expect(placement.s[hyphen + 1]).toBeCloseTo(placement.s[hyphen]!, 3);
  });
});

describe('typing into a single line', () => {
  const line = (text: string, x = 50): string => `BT /F1 10 Tf ${x} 700 Td (${text}) Tj ET`;

  it('grows to the right', async () => {
    const block = await blockOf(line('Total due'));
    const edit = replace(original(block), 'due', 'amount due today');
    const placement = run(block, edit);
    expect(rows(edit, placement)).toEqual(['Total amount due today']);
    expect(placement.lines[0]!.s0).toBe(50);
    expect(placement.lines[0]!.s1).toBeCloseTo(50 + textWidth('Total amount due today', 10));
  });

  it('wraps at the edge of the page', async () => {
    const block = await blockOf(line('Note:'));
    const edit = replace(original(block), 'Note:', `Note: ${LOREM}`);
    const placement = run(block, edit);
    expect(placement.lines.length).toBeGreaterThan(1);
    for (const row of placement.lines) expect(row.s1).toBeLessThan(612);
  });

  it('keeps the right end of a right-aligned number', async () => {
    const at = (text: string, y: number): string => `BT /F1 10 Tf ${300 - textWidth(text, 10)} ${y} Td (${text}) Tj ET`;
    const block = await blockOf([at('95.00', 700), at('1220.00', 685), at('480.00', 670)].join('\n'));
    const edit = replace(original(block), '95.00', '19500.00');
    const placement = run(block, edit);
    expect(placement.lines[0]!.s1).toBeCloseTo(300);
    expect(placement.lines[0]!.s0).toBeCloseTo(300 - textWidth('19500.00', 10));
  });

  it('keeps the middle of centred text', async () => {
    const title = 'Quarterly report';
    const block = await blockOf(line(title, 306 - textWidth(title, 10) / 2));
    expect(block.align).toBe('center');
    const edit = replace(original(block), 'Quarterly', 'Annual');
    const [row] = run(block, edit).lines;
    expect((row!.s0 + row!.s1) / 2).toBeCloseTo(306, 1);
  });

  it('stays a line of its own when it is emptied', async () => {
    const block = await blockOf(line('Total due'));
    const placement = run(block, { ...original(block), chars: [] });
    expect(placement.lines).toHaveLength(1);
    expect(placement.lines[0]).toMatchObject({ from: 0, to: 0, t: 700, s0: 50, s1: 50 });
  });
});

describe('changing the style', () => {
  it('makes room for bigger letters', async () => {
    const { block } = await paragraph(LOREM);
    const edit: BlockEdit = { chars: original(block).chars.map((c) => ({ ...c, style: 1 })), styles: [...block.styles, { ...block.styles[0]!, size: 15 }] };
    const placement = run(block, edit);
    expect(rows(edit, placement)).toEqual(expected(LOREM, { size: 15 }));
    expect(placement.lines[0]!.t).toBe(700);
    expect(placement.lines[0]!.t - placement.lines[1]!.t).toBeCloseTo(18);
  });

  it('changes the alignment without moving words to other lines', async () => {
    const { block, lines } = await paragraph(LOREM);
    const edit: BlockEdit = { ...original(block), align: 'right' };
    const placement = run(block, edit);
    expect(rows(edit, placement)).toEqual(lines);
    for (const line of placement.lines) expect(line.s1).toBeCloseTo(block.right);
  });

  it('wraps the text again in a wider column', async () => {
    const { block } = await paragraph(LOREM);
    const edit: BlockEdit = { ...original(block), right: 350 };
    expect(rows(edit, run(block, edit))).toEqual(expected(LOREM, { width: 300 }));
  });
});

describe('paragraphs, lists and unusual text', () => {
  const lines = (texts: string[], x = 50): string => texts.map((text, i) => `BT /F1 10 Tf ${x} ${700 - i * 12} Td (${text}) Tj ET`).join('\n');

  it('has an empty line below after Enter at the very end', async () => {
    const block = await blockOf(lines(['Total due']));
    const edit = replace(original(block), 'due', 'due\n');
    const placement = run(block, edit);
    expect(placement.lines).toHaveLength(2);
    expect(placement.lines[1]).toMatchObject({ from: 10, to: 10, t: 688, s0: 50 });
  });

  it('keeps empty lines between paragraphs', async () => {
    const block = await blockOf(lines(['Total due']));
    const placement = run(block, replace(original(block), 'due', 'due\n\nPaid'));
    expect(placement.lines.map((line) => line.t)).toEqual([700, 688, 676]);
  });

  it('continues a list item below its text, and starts a new one at the mark', async () => {
    const block = await blockOf(`BT /F1 10 Tf 50 700 Td (1.) Tj 14 0 Td (First point of the agenda) Tj ET`);
    const start = block.chars.find((c) => c.text === 'F')!.s;
    const placement = run(block, replace(original(block), 'agenda', `agenda. ${LOREM.slice(0, 100)}\nMore about it\n2. Second`));
    const [first, second, third, item] = placement.lines;
    expect(first!.s0).toBe(50);
    expect(second!.s0).toBeCloseTo(start);
    expect(third!.s0).toBeCloseTo(start);
    expect(item!.s0).toBe(50);
  });

  it('respects a line that ended early, but fills it again after text was removed', async () => {
    const rows = ['The meeting of the committee takes place in the', 'large hall, and everybody who has something', 'to say about it is very welcome to come and join us', 'there.'];
    const block = await blockOf(lines(rows));
    expect(block.lines).toHaveLength(4);
    const typo = replace(original(block), 'everybody', 'everyb0dy');
    expect(rowsOf(typo, block)).toEqual(rows.map((row) => row.replace('everybody', 'everyb0dy')));
    const shorter = replace(original(block), 'everybody who has something', 'all');
    expect(rowsOf(shorter, block)[1]).toBe('large hall, and all to say about it is very');
  });

  it('never breaks at a no-break space, and may break between Chinese characters', async () => {
    const block = await blockOf(lines(['Note:']));
    const edit = replace(original(block), 'Note:', `${'a'.repeat(88)} 10\u00a0km`);
    expect(rowsOf(edit, block).at(-1)).toBe('10\u00a0km');
    const wide = replace(original(block), 'Note:', '\u6f22'.repeat(150) + '\u3002');
    const rows = rowsOf(wide, block);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((row) => !row.startsWith('\u3002'))).toBe(true);
  });

  it('sets a line with one big word further down, and the next one as usual', async () => {
    const { block } = await paragraph(LOREM);
    const at = block.lines[2]!.from;
    const edit: BlockEdit = { chars: original(block).chars.map((c, i) => (i >= at && i < at + 3 ? { ...c, style: 1 } : c)), styles: [...block.styles, { ...block.styles[0]!, size: 20 }] };
    const gaps = run(block, edit).lines.slice(1).map((line, i, all) => Math.round((i === 0 ? 700 : all[i - 1]!.t) - line.t));
    expect(gaps.slice(0, 4)).toEqual([12, 24, 12, 12]);
  });
});

describe('any edit', () => {
  /** Small, fast and the same on every run. */
  const random = (seed: number) => (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };

  it.each(['left', 'justify', 'center', 'right'] as const)('keeps every character, in order and inside the column (%s)', async (align) => {
    const { block } = await paragraph(LOREM, { align, indent: align === 'justify' ? 12 : 0 });
    const next = random(7);
    const pick = (n: number): number => Math.floor(next() * n);
    for (let round = 0; round < 150; round++) {
      let edit = original(block);
      for (let change = 0; change < 1 + pick(6); change++) {
        const at = pick(edit.chars.length + 1);
        const typed = ['a', ' ', '\n', 'wonderful ', '- ', ' ', 'incomprehensibilities', '.', 'x y z '][pick(9)]!;
        edit = { ...edit, chars: [...edit.chars.slice(0, at), ...[...typed].map((text) => ({ text, style: 0 })), ...edit.chars.slice(at + pick(30))] };
      }
      const placement = run(block, edit);
      let at = 0;
      for (const [n, line] of placement.lines.entries()) {
        expect(line.from).toBe(at);
        at = line.to;
        expect(line.s1).toBeLessThanOrEqual(270.3);
        expect(line.s0).toBeGreaterThanOrEqual(49.7);
        if (n > 0) expect(line.t).toBeLessThan(placement.lines[n - 1]!.t);
        const shown = edit.chars.slice(line.from, line.to).findLastIndex((c) => c.text.trim() !== '');
        for (let i = line.from; i < line.from + shown; i++) {
          const distance = placement.s[i + 1]! - placement.s[i]!;
          expect(distance).toBeGreaterThan(0.7 * placement.width[i]!);
        }
      }
      expect(at).toBe(edit.chars.length);
    }
  });
});
