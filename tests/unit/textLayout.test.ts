import { describe, expect, it } from 'vitest';
import type { PDFContext } from '@cantoo/pdf-lib';
import { layoutText, type TextBlock } from '@/pdf/text/layout';
import { drawnFont, helvetica, rawPdf, subsetFont } from '../helpers/rawPdf';
import { readContent } from '../helpers/textEngine';
import { LOREM, textWidth, typeset } from '../helpers/typeset';

async function layout(content: string, extra: { resources?: (c: PDFContext) => Record<string, unknown>; rotate?: number } = {}): Promise<TextBlock[]> {
  const doc = await rawPdf((c) => [
    { content, rotate: extra.rotate, resources: { Font: { F1: helvetica(c), B: helvetica(c, 'WinAnsiEncoding', 'Helvetica-Bold') }, ...extra.resources?.(c) } },
  ]);
  return layoutText(await readContent(doc), [0, 0, 612, 792]);
}
const textOf = (block: TextBlock): string => block.lines.map((line) => line.chars.map((c) => c.text).join('')).join('|');
const texts = (blocks: TextBlock[]): string[] => blocks.map(textOf);
const at = (x: number, y: number, text: string, font = 'F1', size = 10): string => `BT /${font} ${size} Tf ${x} ${y} Td (${text}) Tj ET`;

describe('lines', () => {
  it('joins the pieces of a line and finds its spaces', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (Hello) Tj 26 0 Td (big) Tj 18 0 Td [(wor) -20 (ld)] TJ ET');
    expect(texts(blocks)).toEqual(['Hello big world']);
    expect(blocks[0]!.lines[0]!.chars.map((c) => c.gap ?? false).filter(Boolean)).toHaveLength(2);
  });

  it('puts words in reading order, whatever order they are drawn in', async () => {
    const blocks = await layout('BT /F1 10 Tf 80 700 Td (world) Tj ET BT /F1 10 Tf 53 700 Td (Hello) Tj ET');
    expect(texts(blocks)).toEqual(['Hello world']);
  });

  it('measures drawn letters by their height, whatever size the file states', async () => {
    const words = (x: number, y: number): string => `1 0 0 1 ${x / 0.12} ${y / 0.12} Tm (Hello) Tj 1 0 0 1 ${(x + 26) / 0.12} ${y / 0.12} Tm (big) Tj 1 0 0 1 ${(x + 44) / 0.12} ${y / 0.12} Tm (world) Tj`;
    for (const [perEm, x, y, size] of [[1000 / 12, 1, 1, 1], [1000, 0.001, 0.001, 1000 / 12], [500, 0.01, 0.01, 1000 / 60], [1000 / 12, 1, -1, 1]] as const) {
      const blocks = await layout(`q 0.12 0 0 0.12 0 0 cm BT /T ${size} Tf ${words(50, 700)} ${words(50, 688)} ET Q`, { resources: (c) => ({ Font: { T: drawnFont(c, 'Helo bigwrd', perEm, { matrix: [x, 0, 0, y, 0, 0] }) } }) });
      expect(texts(blocks)).toEqual(['Hello big world', 'Hello big world']);
      expect(blocks[0]!.styles[0]!.size).toBeCloseTo(10, 0);
    }
  });

  it('does not take two unknown letters for one that is printed twice', async () => {
    const doc = await rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'AB', { toUnicode: false });
      const line = (first: string, second: string): string => `${encode(first)} Tj 1 0 Td ${encode(second)} Tj`;
      return [{ content: `BT /S 20 Tf 50 700 Td ${line('A', 'B')} 0 -200 Td ${line('A', 'A')} ET`, resources: { Font: { S: ref } } }];
    });
    const blocks = layoutText(await readContent(doc), [0, 0, 612, 792]);
    expect(blocks.flatMap((block) => block.lines[0]!.chars.map((char) => char.glyphs.length))).toEqual([1, 1, 2]);
  });

  it('finds marks that are drawn on their own and have no width', async () => {
    const doc = await rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'xab\u0301', { widths: { '\u0301': 0 } });
      return [{ content: `0 0 612 792 re W n BT /S 10 Tf 50 700 Td ${encode('x')} Tj 5 0 Td ${encode('\u0301')} Tj ${encode('ab')} Tj ET`, resources: { Font: { S: ref } } }];
    });
    const page = await readContent(doc);
    expect(page.shows.map((show) => [show.glyphs[0]!.width > 0, show.hidden])).toEqual([[true, undefined], [false, undefined], [true, undefined]]);
    expect(texts(layoutText(page, [0, 0, 612, 792]))).toEqual(['x\u0301ab']);
  });

  it('does not take wide letter spacing for spaces', async () => {
    const blocks = await layout('BT /F1 10 Tf 3 Tc 50 700 Td (WIDE TITLE) Tj ET');
    expect(texts(blocks)).toEqual(['WIDE TITLE']);
  });

  it('keeps columns apart', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (Left column text) Tj 150 0 Td (Right column text) Tj ET');
    expect(texts(blocks)).toEqual(['Left column text', 'Right column text']);
  });

  it('keeps table cells apart when a line separates them', async () => {
    const x = 50 + textWidth('Price', 10);
    const blocks = await layout(`0.5 w ${x + 2} 690 m ${x + 2} 712 l S BT /F1 10 Tf 50 700 Td (Price) Tj ET BT /F1 10 Tf ${x + 4} 700 Td (Tax) Tj ET`);
    expect(texts(blocks)).toEqual(['Price', 'Tax']);
  });

  it('puts superscripts and subscripts on the line they belong to', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (H) Tj /F1 6 Tf 7.4 -2 Td (2) Tj /F1 10 Tf 3.6 2 Td (O and x) Tj /F1 6 Tf 36 4 Td (2) Tj /F1 10 Tf 6 -4 Td (end) Tj ET');
    expect(texts(blocks)).toEqual(['H2O and x2 end']);
    const { styles, lines } = blocks[0]!;
    expect(lines[0]!.chars.filter((c) => c.text === '2').map((c) => Math.round(styles[c.style]!.rise * 10) / 10)).toEqual([-2, 4]);
  });

  it('treats letters that are printed twice as one', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (Bold) Tj ET BT /F1 10 Tf 50.3 700 Td (Bold) Tj ET');
    expect(texts(blocks)).toEqual(['Bold']);
    expect(blocks[0]!.lines[0]!.chars[0]!.glyphs).toHaveLength(2);
  });

  it('takes the look of the copy on top when text has a shadow', async () => {
    const [block] = await layout('BT /F1 10 Tf 0.7 g 50.6 699.4 Td (Shadow) Tj ET BT /F1 10 Tf 0 0 1 rg 50 700 Td (Shadow) Tj ET');
    const [line] = block!.lines;
    expect(line!.chars.map((c) => c.text).join('')).toBe('Shadow');
    expect(line!.chars.map((c) => c.glyphs[0]!.show.state.fill.css)).toEqual(Array(6).fill('#0000ff'));
    expect(line!.chars.map((c) => c.copies?.length)).toEqual(Array(6).fill(1));
    expect([line!.s0, line!.t]).toEqual([50, 700]);
  });

  it('reads an accent and the letter below it as one character', async () => {
    const e = textWidth('e', 10);
    const blocks = await layout(`BT /F1 10 Tf 50 700 Td (caf) Tj ${textWidth('caf', 10) + (e - 3.33) / 2} 0 Td (\\264) Tj ${-(e - 3.33) / 2} 0 Td (e) Tj ET`);
    expect(texts(blocks)).toEqual(['café']);
  });

  it('keeps text of different directions apart', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (Across) Tj ET BT /F1 10 Tf 0 1 -1 0 60 640 Tm (Up the) Tj 33 0 Td (side) Tj ET');
    expect(texts(blocks)).toEqual(['Across', 'Up the side']);
    expect(blocks[1]!.frame.angle).toBeCloseTo(Math.PI / 2);
    expect(blocks[1]!.lines[0]!.chars[0]!.s).toBeCloseTo(640);
    expect(blocks[1]!.lines[0]!.t).toBeCloseTo(-60);
  });
});

describe('paragraphs', () => {
  it('joins wrapped lines', async () => {
    const { content, lines } = typeset(LOREM, { x: 50, y: 700, width: 220 });
    const blocks = await layout(content);
    expect(texts(blocks)).toEqual([lines.join('|')]);
    expect(blocks[0]!.lines.map((line) => line.end)).toEqual([...lines.slice(1).map(() => 'wrap'), 'break']);
    expect(blocks[0]!.leading).toBeCloseTo(12);
    expect(blocks[0]!.align).toBe('left');
  });

  it.each(['justify', 'center', 'right'] as const)('recognises %s alignment', async (align) => {
    const { content, lines } = typeset(LOREM, { x: 50, y: 700, width: 220, align });
    const blocks = await layout(content);
    expect(texts(blocks)).toEqual([lines.join('|')]);
    expect(blocks[0]!.align).toBe(align);
    if (align !== 'center') expect(blocks[0]!.right).toBeCloseTo(270, 0);
  });

  it('starts a new paragraph after a short line, an indent or a wider gap', async () => {
    const first = typeset('Short first paragraph that wraps once and then ends early in the line.', { x: 50, y: 700, width: 220 });
    const second = typeset(LOREM, { x: 50, y: first.y, width: 220, indent: 15 });
    const third = typeset(LOREM.slice(0, 180), { x: 50, y: second.y, width: 220, indent: 15 });
    const fourth = typeset(LOREM.slice(0, 160), { x: 50, y: third.y - 6, width: 220 });
    const blocks = await layout([first, second, third, fourth].map((p) => p.content).join('\n'));
    expect(texts(blocks)).toEqual([first, second, third, fourth].map((p) => p.lines.join('|')));
  });

  it('keeps an address, a heading and list items apart', async () => {
    const rows = ['Shipping address', 'Jane Doe', '42 Long Winding Road', 'Springfield', '1. First item', '2. Second item', '3. Third item'];
    const blocks = await layout(rows.map((row, i) => `BT /${i ? 'F1' : 'B'} 10 Tf 50 ${700 - i * 12} Td (${row}) Tj ET`).join('\n'));
    expect(texts(blocks)).toEqual(rows);
  });

  it('keeps a bold heading apart from the paragraph below it', async () => {
    const heading = 'What the wizards saw on the hill that night';
    const body = typeset(LOREM, { x: 50, y: 688, width: 220 });
    const blocks = await layout(`BT /B 10 Tf 50 700 Td (${heading}) Tj ET\n${body.content}`);
    expect(texts(blocks)).toEqual([heading, body.lines.join('|')]);
  });

  it('joins the lines of a list item, with its number hanging outside', async () => {
    const one = typeset(LOREM.slice(0, 150), { x: 65, y: 700, width: 220 });
    const two = typeset(LOREM.slice(20, 170), { x: 65, y: one.y, width: 220 });
    const number = (n: number, y: number): string => `BT /F1 10 Tf 50 ${y} Td (${n}.) Tj ET`;
    const blocks = await layout([number(1, 700), one.content, number(2, one.y), two.content].join('\n'));
    expect(texts(blocks)).toEqual([`1. ${one.lines.join('|')}`, `2. ${two.lines.join('|')}`]);
  });

  it('keeps table rows apart', async () => {
    const rows = [['Coffee', '2', '7.00'], ['Sandwich with cheese', '1', '12.50'], ['Water', '10', '120.00']];
    const content = rows.flatMap(([name, count, price], i) => [
      `BT /F1 10 Tf 50 ${700 - i * 14} Td (${name}) Tj ET`,
      `BT /F1 10 Tf ${200 - textWidth(count!, 10)} ${700 - i * 14} Td (${count}) Tj ET`,
      `BT /F1 10 Tf ${280 - textWidth(price!, 10)} ${700 - i * 14} Td (${price}) Tj ET`,
    ]);
    const blocks = await layout(content.join('\n'));
    expect(texts(blocks)).toEqual(rows.flat());
    expect(blocks.map((b) => b.align)).toEqual(['left', 'right', 'right', 'left', 'right', 'right', 'left', 'right', 'right']);
  });

  it('separates table cells that have wrapped text', async () => {
    const left = typeset('A description that is long enough to wrap inside its own cell', { x: 50, y: 700, width: 110 });
    const right = typeset('Another cell with text that also needs more than a line', { x: 180, y: 700, width: 110 });
    const below = typeset('The next row has a description that wraps as well, in the same place', { x: 50, y: 655, width: 110 });
    const blocks = await layout(`0.5 w 45 666 m 300 666 l S\n${[left, right, below].map((p) => p.content).join('\n')}`);
    expect(texts(blocks).sort()).toEqual([left, right, below].map((p) => p.lines.join('|')).sort());
  });

  it('turns a hyphen at the end of a line into a soft one', async () => {
    const blocks = await layout(
      ['The committee has not yet made its recom-', 'mendation about the bridge, and well-', 'known experts expect that it will take', 'another month.']
        .map((row, i) => `BT /F1 10 Tf 50 ${700 - i * 12} Td (${row}) Tj ET`)
        .join('\n'),
    );
    expect(texts(blocks)).toEqual(['The committee has not yet made its recom\u00ad|mendation about the bridge, and well-|known experts expect that it will take|another month.']);
    expect(blocks[0]!.lines.map((line) => line.end)).toEqual(['hyphen', 'hyphen', 'wrap', 'break']);
  });
});

describe('what looks like a paragraph but is not one', () => {

  it('rows of a table whose first column nearly fills its width', async () => {
    const rows = [['Deep and wide ensemble model', '41.0'], ['Recurrent ensemble model', '40.2'], ['Convolutional ensemble', '39.9']];
    const blocks = await layout(rows.flatMap(([name, score], i) => [at(50, 700 - i * 11, name!), at(230, 700 - i * 11, score!)]).join('\n'));
    expect(texts(blocks)).toEqual(rows.flat());
  });

  it('short labels on top of each other', async () => {
    expect(texts(await layout([at(60, 700, '30'), at(50, 688, 'iterations')].join('\n')))).toEqual(['30', 'iterations']);
    expect(texts(await layout([at(50, 700, 'plain-18'), at(50, 688, 'plain-34')].join('\n')))).toEqual(['plain-18', 'plain-34']);
  });

  it('sentences that each have their own line', async () => {
    const rows = [
      'Beautiful is better than ugly.', 'Readability counts.', 'Errors should never pass silently.', 'In the face of doubt, refuse the temptation to guess.',
      'There should be one and preferably only one obvious way to do it.', 'Although that way may not be obvious at first unless you know it.', 'Now is better than never.', 'Simple is good.',
    ];
    expect(texts(await layout(rows.map((row, i) => at(50, 700 - i * 12, row)).join('\n')))).toEqual(rows);
  });

  it('listings in a typewriter font, and right-aligned facts', async () => {
    const rows = ['^field trans_date', '2000-01-1 item', '^field description', 'Description for it', '^field trans_type', 'TYPE1 and nothing'];
    const mono = await layout(rows.map((row, i) => at(50, 700 - i * 12, row, 'M')).join('\n'), { resources: (c) => ({ Font: { M: helvetica(c, 'WinAnsiEncoding', 'Courier') } }) });
    expect(texts(mono)).toEqual(rows);
    const facts = ['Depth measured from the top of the cellar at 389 metres (LFP)', 'Start of drilling in April 2019, end of drilling in November', 'Coordinates: 2 681 446 east and 1 266 298 north'];
    expect(texts(await layout(facts.map((row, i) => at(500 - textWidth(row, 10), 700 - i * 12, row)).join('\n')))).toEqual(facts);
  });

  it('footnotes, and bullets without a space', async () => {
    const note = (n: number, y: number): string => `BT /F1 6 Tf 50 ${y + 3.5} Td (${n}) Tj /F1 10 Tf 4 -3.5 Td (202${n} estimate of all) Tj ET`;
    expect(texts(await layout([note(1, 700), note(2, 688), note(3, 676)].join('\n')))).toEqual(['12021 estimate of all', '22022 estimate of all', '32023 estimate of all']);
    const bullets = ['\\267Developing good strategies', '\\267Scoping support networks', '\\267Managing the feelings'];
    expect(await layout(bullets.map((row, i) => at(50, 700 - i * 12, row)).join('\n'))).toHaveLength(3);
  });

  it('a name above an address in another typeface', async () => {
    const blocks = await layout([at(60, 700, 'Example Research'), at(50, 688, 'someone@example.com', 'M')].join('\n'), {
      resources: (c) => ({ Font: { F1: helvetica(c), M: helvetica(c, 'WinAnsiEncoding', 'Courier') } }),
    });
    expect(texts(blocks)).toEqual(['Example Research', 'someone@example.com']);
  });
});

describe('lines of a paragraph', () => {
  it('continue a sentence even where the next word would have fitted', async () => {
    const rows = ['So they pushed it down into the', 'black mud beneath the water at the foot of the old', 'tree and left it there.'];
    expect(texts(await layout(rows.map((row, i) => `BT /F1 10 Tf 50 ${700 - i * 12} Td (${row}) Tj ET`).join('\n')))).toEqual([rows.join('|')]);
  });

  it('do not run into the next list item, whose bullet stands apart', async () => {
    const rows = ['integer containing the number of bytes', 'string naming the colour space', 'boolean telling whether it is used'];
    const blocks = await layout(rows.map((row, i) => `BT /F1 10 Tf 50 ${700 - i * 12} Td (\\267) Tj 18 0 Td (${row}) Tj ET`).join('\n'));
    expect(texts(blocks).filter((text) => text.length > 1)).toEqual(rows);
  });

  it('keep their size when a space or a full stop has another one', async () => {
    const rows = ['A line of text that is long enough to have wrapped here because', 'the next word did not fit any more'];
    const blocks = await layout(`BT /F1 10 Tf 50 700 Td (${rows[0]}) Tj ET BT /F1 10 Tf 50 688 Td (${rows[1]}) Tj /F1 13 Tf (. ) Tj ET`);
    expect(texts(blocks)).toEqual([`${rows[0]}|${rows[1]}. `]);
  });

  it('continue a sentence in centred text, however wide other lines are', async () => {
    const rows = ['A dish of grilled vegetables with a cream of red', 'peppers and herbs from the garden.', 'Another dish that is described in one single line that is much wider than that.'];
    const blocks = await layout(rows.map((row, i) => `BT /F1 10 Tf ${306 - textWidth(row, 10) / 2} ${700 - i * 13 - (i > 1 ? 10 : 0)} Td (${row}) Tj ET`).join('\n'));
    expect(texts(blocks)).toEqual([`${rows[0]}|${rows[1]}`, rows[2]]);
  });

  it('include a bold lead-in that is set apart from the text after it', async () => {
    const lead = textWidth('Lead-in', 10);
    const rest = typeset(LOREM, { x: 50, y: 700, width: 240, indent: lead + 14, align: 'justify' });
    const blocks = await layout(`BT /B 10 Tf 50 700 Td (Lead-in) Tj ET\n${rest.content}`);
    expect(texts(blocks)).toEqual([`Lead-in ${rest.lines.join('|')}`]);
  });

  it('are not right-aligned only because an indented line ends with them', async () => {
    const first = typeset(LOREM, { x: 50, y: 700, width: 240, align: 'justify' });
    const words = LOREM.split(' ').slice(0, 9).join(' ');
    const y = first.y;
    const free = 225 - textWidth(words, 10);
    const blocks = await layout(`${first.content}\nBT /F1 10 Tf ${free / 8} Tw 65 ${y} Td (${words}) Tj ET`);
    expect(blocks.map((b) => b.align)).toEqual(['justify', 'justify']);
    expect(blocks[1]!.lines).toHaveLength(1);
  });
});

describe('underlines', () => {
  it('belong to the text above them', async () => {
    const w = textWidth('Read ', 10);
    const u = textWidth('this', 10);
    const blocks = await layout(`BT /F1 10 Tf 50 700 Td (Read this now) Tj ET ${50 + w} 698 ${u} 0.6 re f`);
    const { chars } = blocks[0]!.lines[0]!;
    expect(chars.filter((c) => blocks[0]!.styles[c.style]!.underline).map((c) => c.text).join('')).toBe('this');
  });

  it('are not mistaken for table borders', async () => {
    const blocks = await layout('BT /F1 10 Tf 50 700 Td (Cell) Tj ET 45 697 200 0.6 re f');
    expect(blocks[0]!.styles.some((s) => s.underline)).toBe(false);
  });
});

describe('columns', () => {
  it('see that text is justified although full stops hang over the margin', async () => {
    const { lines } = typeset(LOREM, { x: 50, y: 700, width: 220 });
    const content = lines.map((line, i) => {
      const free = 220 + (i % 2 ? 2.5 : 0) - textWidth(line, 10);
      return `BT /F1 10 Tf ${i < lines.length - 1 ? (free / (line.split(' ').length - 1)).toFixed(4) : 0} Tw 50 ${700 - i * 12} Td (${line}) Tj ET`;
    });
    const [block] = await layout(content.join('\n'));
    expect(block).toMatchObject({ align: 'justify', left: 50 });
  });

  it('do not take ragged lines of nearly the same length for justified ones', async () => {
    const [block] = await layout(['The quick brown fox jumps over the lazy dog and', 'The quick brown fox jumps over the lazy cat and', 'the seven wizards.'].map((line, i) => at(50, 700 - i * 12, line)).join('\n'));
    expect(block).toMatchObject({ align: 'left' });
    expect(block!.lines).toHaveLength(3);
  });

  it('give short paragraphs the width of longer ones above or below', async () => {
    const long = typeset(LOREM, { x: 50, y: 700, width: 220, align: 'justify' });
    const short = typeset('Then the wizards packed their bags and left the village for good, late at night.', { x: 50, y: long.y - 8, width: 220, align: 'justify' });
    const blocks = await layout(`${long.content}\n${short.content}\n${at(50, short.y - 8, 'The end')}\n${at(400, short.y - 8, 'Margin note')}`);
    expect(blocks.map((b) => b.lines.length)).toEqual([long.lines.length, 2, 1, 1]);
    expect(blocks.map((b) => b.align)).toEqual(['justify', 'justify', 'justify', 'left']);
    for (const block of blocks.slice(0, 3)) expect(block.right).toBeCloseTo(270);
    expect(blocks.map((b) => b.hasColumn)).toEqual([true, true, true, false]);
  });
});
