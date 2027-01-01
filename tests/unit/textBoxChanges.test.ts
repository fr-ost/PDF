import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFHexString, PDFName, type PDFObject } from '@cantoo/pdf-lib';
import { exportEdits } from '@/pdf/engines/editorExport';
import type { BlockChange, BlockEdit, BlockInfo, PageText } from '@/pdf/text/model';
import { getDict, getStream, rawText, streamBytes } from '@/pdf/text/pdfObjects';
import { original, replace, restyle } from '../helpers/editing';
import { source } from '../helpers/fixtures';
import { annotationsOf, changed, entryOf, openSession, pageWithNotes, quadsOf, type Changed } from '../helpers/notes';
import { extractText, renderPage, textBoxesIn } from '../helpers/pdfjs';
import { helvetica } from '../helpers/rawPdf';
import { LEADING, acrobatBox, boxesOf, firefoxBox, typed } from '../helpers/textBoxes';
import { loadCMap, loadFontFile } from '../helpers/textEngine';
import { textWidth } from '../helpers/typeset';

const RED: [number, number, number] = [230, 26, 51];
const YELLOW: [number, number, number] = [255, 255, 204];
const WHITE: [number, number, number] = [255, 255, 255];

/** Changes the first text box of a page. */
const changeBox = (doc: PDFDocument, change: (block: BlockInfo) => Omit<BlockChange, 'id'>): Promise<Changed> =>
  changed(doc, (page) => {
    const [block] = boxesOf(page);
    return { blocks: [{ id: block!.id, ...change(block!) }] };
  });
const retype = (doc: PDFDocument, edit: (edit: BlockEdit) => BlockEdit): Promise<Changed> => changeBox(doc, (block) => ({ edit: edit(original(block)) }));
const add = (text: string) => (edit: BlockEdit): BlockEdit => ({ ...edit, chars: [...edit.chars, ...[...text].map((letter) => ({ text: letter, style: edit.chars.at(-1)!.style }))] });

/** A saved page, opened again. */
const reopen = async (doc: PDFDocument, page = 0): Promise<PageText> => (await openSession(doc)).page(page);
const boxOf = async (doc: PDFDocument): Promise<BlockInfo> => boxesOf(await reopen(doc))[0]!;
const rectIn = (doc: PDFDocument, index = 0): number[] => entryOf(annotationsOf(doc)[index]!, 'Rect')!.slice(1, -1).trim().split(' ').map(Number);
const contentOf = (doc: PDFDocument): string => rawText(streamBytes(getStream(doc.getPage(0).node, 'Contents')!)!);
const drawingOf = (doc: PDFDocument, index = 0): string => rawText(streamBytes(getStream(getDict(annotationsOf(doc)[index], 'AP'), 'N')!)!);

describe('typing into a text box', () => {
  it('changes its drawing and nothing of the page', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 340], { lines: ['Checked by me'] })]);
    const before = await boxOf(doc);
    const { file, shown } = await retype(doc, (edit) => replace(edit, 'me', 'Anna'));
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Checked by Anna'], text: 'Checked by Anna' }]);
    expect(contentOf(file)).toBe(contentOf(doc));
    const after = await boxOf(file);
    expect(after.chars.slice(0, 11)).toEqual(before.chars.slice(0, 11));
    expect(after.lines[0]!.t).toBeCloseTo(before.lines[0]!.t, 3);
    // The page in the editor is the same.
    expect(drawingOf(shown)).toBe(drawingOf(file));
  });

  it('tells other apps what it says now', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 220, 400], { lines: ['Please sign here ', 'and send it back.'], text: 'Please sign here and send it back.', border: 1 })]);
    const { file } = await retype(doc, add('\nThank you (and hello)'));
    const [box] = annotationsOf(file);
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ text: 'Please sign here and send it back.\rThank you (and hello)' }]);
    // This would still say the old text.
    expect(box!.has(PDFName.of('RC'))).toBe(false);
    expect(typed(await boxOf(file))).toBe('Please sign here and send it back.\nThank you (and hello)');
  });

  it('keeps the empty lines above its text', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 340], { lines: ['Hello'], text: '\r\rHello' })]);
    const { file } = await retype(doc, add('!'));
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Hello!'], text: '\r\rHello!' }]);
  });

  it('keeps the size and colour that the file states in step with the letters', async () => {
    const look = { size: 20, color: '#ff8000' };
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 340], { lines: ['Hello'] }), firefoxBox(tools, [72, 500], { lines: ['Hello'] })]);
    const { file } = await changed(doc, (page) => ({ blocks: boxesOf(page).map((block) => ({ id: block.id, edit: restyle(original(block), 'Hello', look) })) }));
    const [acrobat, firefox] = annotationsOf(file);
    expect(entryOf(acrobat!, 'DS')).toBe('(font: Helvetica,sans-serif 20pt; text-align:left; color:#ff8000 )');
    // There it is the colour of the border.
    expect(entryOf(acrobat!, 'DA')).toBe('(0.9 0.1 0.2 rg /Helv 20 Tf)');
    expect(entryOf(firefox!, 'DA')).toBe('(/Helv 20 Tf 1 0.502 0 rg)');
    expect(boxesOf(await reopen(file)).map(({ styles: [style] }) => ({ size: Number(style!.size.toFixed(3)), color: style!.color }))).toEqual([look, look]);
  });

  it('finds letters that its font does not have', async () => {
    const doc = await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['Width'] })]);
    const { file } = await retype(doc, add(' Ω Ж'));
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Width Ω Ж'] }]);
  });

  it('leaves the lines above and below as they are', async () => {
    // Centred, so that every line begins somewhere else.
    const centred = ['BT /Helv 12 Tf 0 g 40 64 Td (First line) Tj', '-10 -14 Td (The second line) Tj', '10 -28 Td (Last one) Tj ET'];
    const doc = await pageWithNotes((tools) => [
      tools.note('FreeText', [100, 300, 233, 380], { Q: 1, Contents: PDFHexString.fromText('First line\rThe second line\r\rLast one'), AP: { N: tools.drawing(centred.join(' '), 133, 80, { Resources: { Font: { Helv: helvetica(tools.context) } } }) } }),
    ]);
    expect(typed(await boxOf(doc))).toBe('First line\nThe second line\n\nLast one');
    const { file } = await retype(doc, (edit) => replace(edit, 'second', 'middle'));
    const drawing = drawingOf(file);
    expect(drawing).toContain('40 64 Td (First line) Tj');
    expect(drawing).toContain('(Last one) Tj');
    expect(typed(await boxOf(file))).toBe('First line\nThe middle line\n\nLast one');
  });

  it('joins and divides lines', async () => {
    const doc = await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['One', 'Two', 'Three'] })]);
    const before = await boxOf(doc);
    const joined = await retype(doc, (edit) => replace(edit, '\n', ' '));
    expect(await textBoxesIn(joined.file.bytes)).toMatchObject([{ lines: ['One Two', 'Three'], text: 'One Two\rThree' }]);
    const divided = await retype(doc, (edit) => replace(edit, 'Two', 'T\n\nwo'));
    expect(await textBoxesIn(divided.file.bytes)).toMatchObject([{ text: 'One\rT\r\rwo\rThree' }]);
    const after = await boxOf(divided.file);
    expect(after.lines.map(({ t }) => (before.lines[0]!.t - t) / before.leading)).toEqual([0, 1, 2, 3, 4].map((n) => expect.closeTo(n, 3)));
    expect(after.lines.every(({ s0 }) => Math.abs(s0 - before.left) < 0.01)).toBe(true);
  });

  it('works in several boxes at once', async () => {
    const doc = await pageWithNotes((tools) => ['One', 'Two', 'Three'].map((word, i) => firefoxBox(tools, [72, 600 - 50 * i], { lines: [word] })));
    const { file } = await changed(doc, (page) => ({ blocks: boxesOf(page).filter((_, i) => i !== 1).map((block) => ({ id: block.id, edit: add('!')(original(block)) })) }));
    expect((await textBoxesIn(file.bytes)).map(({ lines }) => lines)).toEqual([['One!'], ['Two'], ['Three!']]);
  });
});

describe('the box of a changed text', () => {
  const border = 2;
  const framed = (rect: [number, number, number, number]): Promise<PDFDocument> =>
    pageWithNotes((tools) => [acrobatBox(tools, rect, { lines: ['Please sign here ', 'and send it back.'], text: 'Please sign here and send it back.', border })], { content: '' });
  const leading = LEADING * 12;

  it('grows downwards with its frame when there are more lines', async () => {
    const rect: [number, number, number, number] = [100, 300, 216, 336];
    const { file, notes } = await retype(await framed(rect), add('\nThen\nanother\none'));
    const [x0, bottom, x1, top] = rectIn(file) as [number, number, number, number];
    expect([x0, x1, top]).toEqual([100, 216, 336]);
    // It was as high as its two lines, so three more have to fit in.
    expect(bottom).toBeLessThan(300 - 2.5 * leading);
    expect(bottom).toBeGreaterThan(300 - 3.5 * leading);
    expect(notes[0]!.box.h).toBeCloseTo(336 - bottom, 1);
    const after = await boxOf(file);
    expect(typed(after)).toBe('Please sign here and send it back.\nThen\nanother\none');
    expect(after.styles).toMatchObject([{ size: 12, stretch: 1 }]);
    expect(after.lines.at(-1)!.t).toBeGreaterThan(bottom);

    const page = await renderPage(file.bytes, 1, 4);
    const at = (x: number, y: number): [number, number, number] => page.pixel(x, 792 - y);
    for (const [x, y] of [[101, 335], [101, bottom + 1], [215, bottom + 1], [215, 300]] as const) expect(at(x, y)).toEqual(RED);
    // No line where the box ended before, and its colour goes on to the new end.
    expect(at(210, 301)).toEqual(YELLOW);
    expect(at(210, bottom + 4)).toEqual(YELLOW);
    expect(at(210, bottom - 2)).toEqual(WHITE);
    // All letters can be seen: dark pixels in the last line.
    const { t, s0 } = after.lines.at(-1)!;
    const letters = Array.from({ length: 80 }, (_, i) => at(s0 + i / 4, t + 3)).filter(([red]) => red < 130);
    expect(letters.length).toBeGreaterThan(5);
  });

  it('fills free room first, and does not shrink', async () => {
    const rect: [number, number, number, number] = [100, 250, 216, 336];
    const doc = await framed(rect);
    expect(rectIn((await retype(doc, add('\nThank you'))).file)).toEqual(rect);
    expect(rectIn((await retype(doc, (edit) => replace(edit, ' and send it back.', ''))).file)).toEqual(rect);
  });

  it('grows to the side when nothing says where its lines end', async () => {
    const width = textWidth('Approved', 12);
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 100 + width, 314], { lines: ['Approved'] })]);
    const { file } = await retype(doc, add(' by everyone who was there'));
    const [x0, y0, x1, y1] = rectIn(file) as [number, number, number, number];
    expect([x0, y0, y1]).toEqual([100, 300, 314]);
    expect(x1).toBeCloseTo(100 + textWidth('Approved by everyone who was there', 12), 1);
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Approved by everyone who was there'] }]);
  });

  it('grows with its longest line, and aligns the others to it', async () => {
    const doc = await pageWithNotes((tools) => [firefoxBox(tools, [100, 340], { lines: ['A short line', 'Two'], size: 12 })]);
    const longest = textWidth('A line that is longer', 12);
    for (const [align, share] of [['left', 0], ['center', 0.5], ['right', 1]] as const) {
      const { file } = await retype(doc, (edit) => ({ ...replace(edit, 'short line', 'line that is longer'), align }));
      const [x0, , x1] = rectIn(file) as [number, number, number, number];
      expect(x0).toBeCloseTo(100, 2);
      expect(x1).toBeCloseTo(100 + longest, 1);
      const after = await boxOf(file);
      expect(after.align).toBe(align);
      expect(after.lines.map(({ s0 }) => s0)).toEqual([expect.closeTo(100, 1), expect.closeTo(100 + share * (longest - textWidth('Two', 12)), 1)]);
      expect(entryOf(annotationsOf(file)[0]!, 'Q')).toBe(String(2 * share));
    }
  });

  it('gets the width that someone gives it, with its frame', async () => {
    const doc = await framed([100, 250, 216, 336]);
    for (const by of [80, -30]) {
      const { file } = await changeBox(doc, (block) => ({ edit: { ...original(block), right: block.right + by } }));
      expect(rectIn(file)[2]).toBeCloseTo(216 + by, 1);
      const page = await renderPage(file.bytes, 1, 4);
      expect(page.pixel(215 + by, 792 - 320)).toEqual(RED);
      expect(page.pixel(210 + by, 792 - 320)).toEqual(YELLOW);
      expect(page.pixel(219 + by, 792 - 320)).toEqual(WHITE);
      expect((await boxOf(file)).lines.length).toBe(by > 0 ? 1 : 3);
    }
  });

  it('shows all lines again, also those that did not fit before', async () => {
    const doc = await framed([100, 316, 216, 336]);
    const { file } = await retype(doc, (edit) => replace(edit, 'Please', 'You'));
    const after = await boxOf(file);
    expect(rectIn(file)[1]).toBeLessThan(after.lines.at(-1)!.t - 2);
  });
});

describe('the drawing of a text box', () => {
  /** A line goes from far away to the left edge of a framed box. */
  const pointing = (margins: number[], right = 300): Promise<PDFDocument> =>
    pageWithNotes((tools) => {
      const content = '1 0 0 RG 1 w 5 5 m 100 50 l S 1 1 0.8 rg 100.5 40.5 99 19 re B BT /Helv 12 Tf 0 g 103 46 Td (Look here) Tj ET';
      return [tools.note('FreeText', [100, 300, right, 400], {
        IT: 'FreeTextCallout', CL: [105, 305, 200, 350], RD: margins,
        AP: { N: tools.drawing(content, 200, 100, { Resources: { Font: { Helv: helvetica(tools.context) } } }) },
      })];
    });

  it('stays connected with what it points to', async () => {
    const isRed = ([r, g, b]: readonly number[]): boolean => r! > 200 && g! < 150 && b! < 150;
    const doc = await pointing([100, 40, 0, 40]);
    for (const [by, edge, height] of [[-20, 180, 344], [30, 230, 340.5]] as const) {
      const { file } = await changeBox(doc, (block) => ({ edit: { ...original(block), left: block.left + by } }));
      expect(rectIn(file)).toEqual([100, 300, 300, 400]);
      expect(entryOf(annotationsOf(file)[0]!, 'CL')).toBe(`[ 105 305 ${edge} 350 ]`);
      expect(entryOf(annotationsOf(file)[0]!, 'RD')).toBe(`[ ${100 + by} 40 0 40 ]`);
      const page = await renderPage(file.bytes, 1, 4);
      expect(page.pixel(edge + 1.5, 792 - 345)).toEqual(YELLOW);
      // The line still begins where it did, and ends at the new edge.
      expect(isRed(page.pixel(105.5, 792 - 305.5))).toBe(true);
      expect([-1, 0, 1].some((dy) => isRed(page.pixel(edge === 180 ? 170 : 204, 792 - height + dy)))).toBe(true);
    }
  });

  it('reaches as far as its box when that gets larger than the line is long', async () => {
    const { file } = await changeBox(await pointing([100, 40, 0, 40]), (block) => ({ edit: { ...original(block), left: block.left - 130 } }));
    expect(rectIn(file)).toEqual([70, 300, 300, 400]);
    expect(entryOf(annotationsOf(file)[0]!, 'RD')).toBe('[ 0 40 0 40 ]');
  });

  it('knows its frame also where a margin is a little less than nothing', async () => {
    // Apps that calculate the margins write numbers like this one.
    const doc = await pointing([100, 40, -0.00002, 40]);
    const { file } = await changeBox(doc, (block) => ({ edit: { ...original(block), right: block.right + 50 } }));
    expect(rectIn(file)).toEqual([100, 300, 350, 400]);
    const page = await renderPage(file.bytes, 1, 4);
    expect(page.pixel(202, 792 - 343)).toEqual(YELLOW);
    expect(page.pixel(198, 792 - 343)).toEqual(WHITE);
    expect(page.pixel(345, 792 - 343)).toEqual(YELLOW);
  });

  it('knows its frame also where only its rectangle was scaled', async () => {
    // Some tools change the size of a page with the rectangles on it, and leave the margins at what the app wrote that drew the box.
    const doc = await pointing([100, 40, 0, 40], 220);
    const { file } = await changeBox(doc, (block) => ({ edit: { ...original(block), right: block.right + 50 } }));
    expect(rectIn(file)).toEqual([100, 300, 270, 400]);
    const page = await renderPage(file.bytes, 1, 4);
    expect(page.pixel(161.5, 792 - 343)).toEqual(YELLOW);
    expect(page.pixel(158.5, 792 - 343)).toEqual(WHITE);
    expect(page.pixel(265, 792 - 343)).toEqual(YELLOW);
    // The margin stays in the measure of the drawing.
    const narrow = (await changeBox(doc, (block) => ({ edit: { ...original(block), left: block.left + 15 } }))).file;
    expect(rectIn(narrow)).toEqual([100, 300, 220, 400]);
    expect((await boxOf(narrow)).box![0]).toBeCloseTo(175, 2);
  });

  it('takes a frame along that reaches further up than across', async () => {
    const doc = await pageWithNotes((tools) => [
      tools.note('FreeText', [100, 300, 200, 400], {
        RD: [6, 20, 6, 20],
        AP: { N: tools.drawing('1 1 0.8 rg 0 0 m 100 0 l 100 100 l 0 100 l h f BT /Helv 12 Tf 0 g 8 50 Td (Cloud) Tj ET', 100, 100, { Resources: { Font: { Helv: helvetica(tools.context) } } }) },
      }),
    ]);
    const { file } = await retype(doc, add('\nof\nwords'));
    const [x0, y0, x1, y1] = rectIn(file) as [number, number, number, number];
    expect([x0, x1, y1]).toEqual([100, 200, 400]);
    expect(y0).toBeLessThan(290);
    const page = await renderPage(file.bytes, 1, 2);
    for (const [x, y] of [[101, y0 + 1], [199, y0 + 1], [101, 399], [199, 399]] as const) expect(page.pixel(x, 792 - y)).toEqual(YELLOW);
  });

  describe('with areas that cut something off', () => {
    /** Some apps cut off right around the letters of a line. */
    const hugged = (): Promise<PDFDocument> =>
      pageWithNotes((tools) => [
        tools.note('FreeText', [100, 300, 300, 340], {
          AP: { N: tools.drawing('1 1 0.8 rg 0 0 200 40 re f q 4 10 60 11 re W n BT /Helv 12 Tf 0 g 4 12 Td (First word) Tj ET Q', 200, 40, { Resources: { Font: { Helv: helvetica(tools.context) } } }) },
        }),
      ]);
    /** How much the first line differs in two files, apart from smoothed edges: the number of pixels. */
    const differences = async (a: PDFDocument, b: PDFDocument): Promise<number> => {
      const [before, after] = [await renderPage(await a.save(), 1, 2), await renderPage(await b.save(), 1, 2)];
      const places = Array.from({ length: 130 * 30 }, (_, i) => [103 + (i % 130) / 2, 792 - 324 + Math.floor(i / 130) / 2] as const);
      return places.filter(([x, y]) => Math.abs(before.pixel(x, y)[0] - after.pixel(x, y)[0]) > 128).length;
    };

    it('shows all of a line that stays, also when there are more', async () => {
      const doc = await hugged();
      const { file } = await retype(doc, add('\nand more\nof them'));
      expect(rectIn(file)[1]).toBeLessThan(300);
      expect(await differences(doc, file)).toBe(0);
    });

    it('shows all of a line that stays, also when the box gets narrower', async () => {
      const doc = await hugged();
      const { file } = await changeBox(doc, (block) => ({ edit: { ...original(block), right: block.right - 110 } }));
      expect(rectIn(file)).toEqual([100, 300, 190, 340]);
      expect(await differences(doc, file)).toBe(0);
    });

    it('shows all of a frame that grows next to a line which leads somewhere', async () => {
      const content = '0 0 200 20 re W n 1 0 0 RG 1 w 5 5 m 100 10 l S 1 1 0.8 rg 100.5 0.5 99 19 re B BT /Helv 12 Tf 0 g 103 6 Td (Look here) Tj ET';
      const doc = await pageWithNotes((tools) => [
        tools.note('FreeText', [100, 300, 300, 320], { RD: [100, 0, 0, 0], AP: { N: tools.drawing(content, 200, 20, { Resources: { Font: { Helv: helvetica(tools.context) } } }) } }),
      ]);
      const { file } = await retype(doc, add('\nand here'));
      const [, bottom] = rectIn(file) as [number, number];
      expect(bottom).toBeLessThan(290);
      const page = await renderPage(file.bytes, 1, 4);
      expect(page.pixel(250, 792 - bottom - 2)).toEqual(YELLOW);
      expect(page.pixel(250, 792 - bottom - 0.5)).toEqual([255, 0, 0]);
    });
  });

  it('can stand at any angle', async () => {
    const [cos, sin] = [Math.cos(0.5), Math.sin(0.5)];
    const width = textWidth('Slanted', 18);
    const doc = await pageWithNotes((tools) => [
      tools.note('FreeText', [200, 300, 300, 360], {
        AP: { N: tools.drawing(`BT /Helv 18 Tf 0 g ${cos} ${sin} ${-sin} ${cos} 12 6 Tm (Slanted) Tj ET`, 100, 60, { Resources: { Font: { Helv: helvetica(tools.context) } } }) },
      }),
    ]);
    const { file } = await retype(doc, add(' text'));
    const [x0, y0, x1, y1] = rectIn(file) as [number, number, number, number];
    const all = textWidth('Slanted text', 18);
    expect(all).toBeGreaterThan(width);
    expect([x0, y0]).toEqual([200, 300]);
    expect(x1).toBeGreaterThan(212 + all * cos - 1);
    expect(y1).toBeGreaterThan(306 + all * sin + 0.8 * 18 * cos);
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Slanted text'] }]);
    const after = await boxOf(file);
    expect(after.styles[0]!.size).toBeCloseTo(18, 3);
  });

  it('can consist of drawings that others could use as well', async () => {
    const doc = await pageWithNotes((tools) => {
      const Font = { Helv: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } };
      const inner = tools.drawing('1 1 0.8 rg 0 0 120 20 re f 0 0 120 20 re W n BT /Helv 12 Tf 0 g 4 6 Td (Inside of it) Tj ET', 120, 20, { Resources: { Font } });
      const AP = { N: tools.drawing('q /X Do Q', 120, 20, { Resources: { XObject: { X: inner } } }) };
      return [tools.note('FreeText', [100, 300, 220, 320], { AP }), tools.note('FreeText', [100, 200, 220, 220], { AP })];
    });
    const { file } = await retype(doc, add('\nand more'));
    expect((await textBoxesIn(file.bytes)).map(({ lines }) => lines)).toEqual([['Inside of it', 'and more'], ['Inside of it']]);
    const bottom = rectIn(file)[1]!;
    expect(bottom).toBeLessThan(290);
    const page = await renderPage(file.bytes, 1, 2);
    expect(page.pixel(215, 792 - bottom - 2)).toEqual(YELLOW);
    expect(page.pixel(215, 792 - 196)).toEqual(WHITE);
  });

  it('can be turned with its page', async () => {
    // Text that runs upwards on a page that is shown turned to the right.
    const width = textWidth('Upright', 18);
    const doc = await pageWithNotes((tools) => [
      tools.note('FreeText', [300, 200, 324, 200 + width], {
        AP: { N: tools.drawing('BT /F1 18 Tf 0 1 -1 0 18 0 Tm (Upright) Tj ET', 24, width, { Resources: { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } } } }) },
      }),
    ], { rotate: 90 });
    const { file, notes } = await retype(doc, add(' text'));
    const [x0, y0, x1, y1] = rectIn(file) as [number, number, number, number];
    expect([x0, y0, x1]).toEqual([300, 200, 324]);
    expect(y1).toBeCloseTo(200 + textWidth('Upright text', 18), 1);
    expect(notes[0]!.box.w).toBeCloseTo(textWidth('Upright text', 18), 1);
    expect(await textBoxesIn(file.bytes)).toMatchObject([{ lines: ['Upright text'] }]);
  });

  it('keeps its scale when viewers have to make it fit', async () => {
    const doc = await pageWithNotes((tools) => [
      tools.note('FreeText', [100, 300, 300, 340], { AP: { N: tools.drawing('BT /F1 6 Tf 1 6 Td (Twice as large) Tj ET', 100, 20, { Resources: { Font: { F1: { Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' } } } }) } }),
    ]);
    const before = await boxOf(doc);
    const { file } = await retype(doc, add('\nas\nit\nwas\nbefore'));
    const after = await boxOf(file);
    expect(after.styles).toMatchObject([{ size: 12 }]);
    expect(after.lines[0]).toMatchObject({ s0: before.lines[0]!.s0, s1: before.lines[0]!.s1, t: before.lines[0]!.t });
    expect(rectIn(file)[1]).toBeLessThan(280);
  });

  it('leaves out only its letters while someone types', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 300, 340], { lines: ['Draft'], border: 2 })], { content: '' });
    const session = await openSession(doc);
    const [block] = boxesOf(await session.page(0));
    for (const change of [{ isLifted: true }, { isLifted: true, deleted: true }]) {
      const { bytes } = await session.preview(0, { blocks: [{ id: block!.id, ...change }] });
      expect(await textBoxesIn(bytes)).toMatchObject([{ lines: [], rect: [100, 300, 300, 340] }]);
      expect((await renderPage(bytes)).pixel(200, 792 - 320)).toEqual(YELLOW);
    }
  });
});

describe('a text box while someone types', () => {
  it('has a frame that grows with the text', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 216, 336], { lines: ['Please sign here ', 'and send it back.'], text: 'Please sign here and send it back.', border: 2 })]);
    const session = await openSession(doc);
    const [block] = boxesOf(await session.page(0));
    const edit = add('\nThank you')(original(block!));
    const still = await PDFDocument.load((await session.preview(0, { blocks: [{ id: block!.id, edit, isLifted: true }] })).bytes);
    const drawn = await PDFDocument.load((await session.preview(0, { blocks: [{ id: block!.id, edit }] })).bytes);
    expect(rectIn(still)).toEqual(rectIn(drawn));
    expect(rectIn(still)[1]).toBeLessThan(300);
    expect(drawingOf(still)).not.toMatch(/\((?:Please|Thank)/);
    const page = await renderPage(await still.save(), 1, 4);
    expect(page.pixel(150, 792 - rectIn(still)[1]! - 4)).toEqual(YELLOW);
  });

  it('moves with its text', async () => {
    const doc = await pageWithNotes((tools) => [acrobatBox(tools, [100, 300, 200, 336], { lines: ['Here'], border: 2 })]);
    const session = await openSession(doc);
    const [block] = boxesOf(await session.page(0));
    const shown = await PDFDocument.load((await session.preview(0, { blocks: [{ id: block!.id, dx: 30, dy: -20, isLifted: true }] })).bytes);
    expect(rectIn(shown)).toEqual([130, 280, 230, 316]);
    expect(drawingOf(shown)).not.toContain('(Here');
  });
});

describe('a text box with what belongs to it', () => {
  it('has the name it had when others of the page are gone', async () => {
    // Some apps write them straight into the list of the page, so only their place tells them apart.
    const doc = await pageWithNotes((tools) => {
      const inline = (text: string, x: number): PDFObject => tools.context.lookup(firefoxBox(tools, [x, 340], { lines: [text] })) as PDFObject;
      return [inline('First', 100), inline('Second', 300)];
    });
    const session = await openSession(doc);
    const page = await session.page(0);
    const [first, second] = boxesOf(page);
    const { notes } = await session.preview(0, { blocks: [{ id: first!.id, deleted: true }] });
    expect(notes).toMatchObject([{ id: page.notes[1]!.id, block: second!.id, text: 'Second' }]);
    const both = await changed(doc, () => ({ blocks: [{ id: first!.id, deleted: true }, { id: second!.id, edit: add('!')(original(second!)) }] }));
    expect(await textBoxesIn(both.file.bytes)).toMatchObject([{ lines: ['Second!'] }]);
  });

  const discussed = (): Promise<PDFDocument> =>
    pageWithNotes((tools) => {
      const box = firefoxBox(tools, [100, 340], { lines: ['Secret note'], more: { T: 'Anna' } });
      const window = tools.note('Popup', [400, 300, 500, 340], { Parent: box });
      const answer = tools.note('Text', [120, 320, 140, 340], { IRT: box, Contents: 'Seen' });
      return [box, window, answer, tools.note('Highlight', [72, 698, 200, 712], { QuadPoints: quadsOf([72, 698, 200, 712]) })];
    });

  it('moves as a whole', async () => {
    const doc = await discussed();
    const [before, text] = [rectIn(doc), drawingOf(doc)];
    const { file, notes } = await changeBox(doc, () => ({ dx: 15, dy: -20 }));
    const by = (rect: number[]): number[] => rect.map((v, i) => Math.round((v + (i % 2 ? -20 : 15)) * 100) / 100);
    expect(rectIn(file).map((v) => Math.round(v * 100) / 100)).toEqual(by(before));
    expect(rectIn(file, 1)).toEqual(by([400, 300, 500, 340]));
    expect(rectIn(file, 2)).toEqual(by([120, 320, 140, 340]));
    expect(rectIn(file, 3)).toEqual([72, 698, 200, 712]);
    expect(drawingOf(file)).toBe(text);
    // The editor still knows that this is a text.
    expect(notes.map(({ kind, block }) => [kind, block !== undefined])).toEqual([['textBox', true], ['highlight', false]]);
  });

  it('moves and changes at the same time', async () => {
    const { file } = await changeBox(await discussed(), (block) => ({ dx: 15, dy: -20, edit: replace(original(block), 'Secret', 'Public') }));
    const [box] = await textBoxesIn(file.bytes);
    expect(box).toMatchObject({ lines: ['Public note'] });
    expect(box!.rect[0]).toBeCloseTo(115, 1);
    expect(box!.rect[3]).toBeCloseTo(320, 1);
  });

  it('goes away as a whole', async () => {
    const { file, notes } = await changeBox(await discussed(), () => ({ deleted: true }));
    expect(annotationsOf(file).map((annotation) => entryOf(annotation, 'Subtype'))).toEqual(['/Highlight']);
    expect(notes.map(({ kind }) => kind)).toEqual(['highlight']);
    const rest = file.context.enumerateIndirectObjects().map(([, object]) => String(object)).join(' ');
    expect(rest).not.toContain('FreeText');
    expect(rest).not.toContain('Popup');
  });
});

it('a final copy has the new text of a text box on the page itself', async () => {
  const doc = await pageWithNotes((tools) => [firefoxBox(tools, [72, 500], { lines: ['Old'] })]);
  const session = await openSession(doc);
  const [block] = boxesOf(await session.page(0));
  const bytes = await exportEdits(source(await doc.save()), { objects: [], assets: {}, pages: { 0: { blocks: [{ id: block!.id, edit: replace(original(block!), 'Old', 'New') }] } }, isFinal: true }, { loadCMap, loadFontFile });
  expect(await textBoxesIn(bytes)).toEqual([]);
  expect(await extractText(bytes)).toEqual(['Some words of the page New']);
});
