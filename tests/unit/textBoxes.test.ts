import { describe, expect, it } from 'vitest';
import type { PDFDocument } from '@cantoo/pdf-lib';
import type { BlockInfo, PageText } from '@/pdf/text/model';
import { openSession, pageWithNotes } from '../helpers/notes';
import { LEADING, acrobatBox, boxesOf, firefoxBox, typed } from '../helpers/textBoxes';
import { textWidth } from '../helpers/typeset';

const pageOf = async (doc: PDFDocument): Promise<PageText> => (await openSession(doc)).page(0);
const boxOn = async (doc: PDFDocument): Promise<BlockInfo> => {
  const [box, ...others] = boxesOf(await pageOf(doc));
  expect(others).toEqual([]);
  expect(box).toBeDefined();
  return box!;
};
const ends = (block: BlockInfo): string[] => block.lines.map(({ end }) => end);

describe('the text of a text box', () => {
  it('is one text, whatever its lines look like', async () => {
    const doc = await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['Dear Sir or Madam,', 'yes.', 'Kind regards'] })]);
    const page = await pageOf(doc);
    expect(page.blocks.map(typed)).toEqual(['Some words of the page', 'Dear Sir or Madam,\nyes.\nKind regards']);
    expect(page.notes.map(({ kind, block }) => [kind, block])).toEqual([['textBox', page.blocks[1]!.id]]);
    expect(page.blocks[1]).toMatchObject({ editable: true, align: 'left', box: page.blocks[1]!.box });
    expect(page.blocks[0]).not.toHaveProperty('box');
    expect(ends(page.blocks[1]!)).toEqual(['break', 'break', 'break']);
  });

  it('is where it is on the page, in the looks it has there', async () => {
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 340], { lines: ['Checked by me'], size: 14 })]));
    const [line] = box.lines;
    expect(line!.s0).toBeCloseTo(100, 2);
    expect(line!.s1).toBeCloseTo(100 + textWidth('Checked by me', 14), 1);
    expect(line!.t).toBeCloseTo(340 - 0.93 * 14, 2);
    expect(box.styles).toMatchObject([{ size: 14, color: '#336699' }]);
  });

  it('tells lines that wrapped from those that someone ended', async () => {
    const text = 'Please sign here and send it back.\rThank you';
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 212, 400], { lines: ['Please sign here ', 'and send it back.', 'Thank you'], text, border: 1 })]));
    expect(typed(box)).toBe(text.replace('\r', '\n'));
    expect(ends(box)).toEqual(['wrap', 'break', 'break']);
  });

  it('keeps blank lines', async () => {
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 400], { lines: ['One', '', '', 'Two'], size: 10 })]));
    expect(typed(box)).toBe('One\n\n\nTwo');
    expect(box.lines.map(({ t }) => Math.round(10 * (box.lines[0]!.t - t)))).toEqual([0, 1, 2, 3].map((i) => Math.round(i * LEADING * 100)));
    expect(ends(box)).toEqual(['break', 'break', 'break', 'break']);
  });

  it('does not get spaces or hyphens where a long word had to wrap', async () => {
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 170, 400], { lines: ['Donaudampf', 'schifffahrts-', 'gesellschaft'], text: 'Donaudampfschifffahrts-gesellschaft', border: 1 })]));
    expect(typed(box)).toBe('Donaudampfschifffahrts-gesellschaft');
    expect(ends(box)).toEqual(['hyphen', 'hyphen', 'break']);
  });

  it('goes by the lines that can be seen if the file tells another text', async () => {
    const box = await boxOn(await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['New text', 'here'], text: 'Old' })]));
    expect(typed(box)).toBe('New text\nhere');
  });
});

describe('the edges of a text box', () => {
  const words = ['Some words that', 'had to wrap'];

  it('are where its lines wrap', async () => {
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 205, 400], { lines: words, text: words.join(' '), border: 1.5 })]));
    expect(box).toMatchObject({ open: false, left: 103 });
    expect(box.right).toBeCloseTo(202, 1);
  });

  it('are not wider than the lines show', async () => {
    const [width, next] = [textWidth('Some words that', 12), textWidth(' had', 12)];
    const box = await boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 180 + next, 400], { lines: words, text: words.join(' '), border: 1 })]));
    expect(box.right).toBeGreaterThanOrEqual(102 + width);
    expect(box.right).toBeLessThan(102 + width + next);
  });

  it('do not stop a text whose box is only as large as its words', async () => {
    const [typewriter, other] = await Promise.all([
      boxOn(await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 102 + textWidth('Approved', 12), 314], { lines: ['Approved'] })])),
      boxOn(await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['Two', 'lines'] })])),
    ]);
    expect([typewriter.open, other.open]).toEqual([true, true]);
  });
});

describe('a text box', () => {
  const kinds = async (doc: PDFDocument): Promise<unknown[]> => (await pageOf(doc)).notes.map(({ kind, block }) => [kind, block]);

  it('stays a note if nobody can say how its text goes on', async () => {
    const doc = await pageWithNotes((tools) => [
      // Without any drawing, without any words, and with words in two directions.
      tools.note('FreeText', [72, 600, 200, 620]),
      acrobatBox(tools, [72, 500, 200, 540], { lines: [] }),
      tools.note('FreeText', [72, 400, 200, 440], { AP: { N: tools.drawing('BT /F1 12 Tf 2 2 Td (Flat) Tj 0 1 -1 0 60 2 Tm (Up) Tj ET', 128, 40, { Resources: { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' } } } }) } }),
    ]);
    expect(await kinds(doc)).toEqual([['textBox', undefined], ['textBox', undefined], ['textBox', undefined]]);
    expect((await pageOf(doc)).blocks.map(typed)).toEqual(['Some words of the page']);
  });

  it('reads the fonts that only it uses', async () => {
    const page = await pageOf(await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['Hi'] })]));
    const { font } = boxesOf(page)[0]!.styles[0]!;
    expect(page.fonts).toContain(font);
    expect(page.newFonts.find(({ id }) => id === font)).toMatchObject({ family: 'Helvetica' });
  });
});
