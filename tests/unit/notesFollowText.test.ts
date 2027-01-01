/** Markings and links that belong to words go where their words go. */
import { PDFDict, PDFName, PDFStream, PDFString, type PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { NoteInfo } from '@/pdf/notes/model';
import type { BlockChange, ImageChange, PageChanges, PageText } from '@/pdf/text/model';
import { streamBytes } from '@/pdf/text/pdfObjects';
import { original, plain, replace } from '../helpers/editing';
import { annotationsOf, changed, entryOf, kindsOf, notesOn, pageWithNotes, quadsOf, type Changed, type Entries, type NoteTools } from '../helpers/notes';
import { plainText } from '../helpers/objectPdf';
import { textWidth } from '../helpers/typeset';

const text = (value: string): PDFString => PDFString.of(value);
const wide = (value: string): number => textWidth(value, 12);
/** The page says "Some words of the page", 72 points from the left and with its baseline at 700. */
const X = 72;
type Corners = [number, number, number, number];
/** Around a part of that line, the way people mark text. */
const around = (before: string, marked: string, y = 700): Corners => [X + wide(before), y - 3, X + wide(before) + wide(marked), y + 9];
const WORDS = around('Some ', 'words');

const marking = ({ note }: NoteTools, kind: string, areas: Corners[], more: Entries = {}) =>
  note(kind, [Math.min(...areas.map((a) => a[0])), Math.min(...areas.map((a) => a[1])), Math.max(...areas.map((a) => a[2])), Math.max(...areas.map((a) => a[3]))], { QuadPoints: quadsOf(...areas), C: [1, 0.8, 0], ...more });
const retyped = (find: string, by: string) => ({ blocks }: PageText): PageChanges => {
  const block = blocks.find(({ chars }) => plain(chars).includes(find))!;
  return { blocks: [{ id: block.id, edit: replace(original(block), find, by) }] };
};
const moved = (find: string, change: Omit<BlockChange, 'id'>) => ({ blocks }: PageText): PageChanges => ({ blocks: [{ ...change, id: blocks.find(({ chars }) => plain(chars).includes(find))!.id }] });
const rects = (doc: PDFDocument): number[][] => annotationsOf(doc).map((annotation) => JSON.parse(entryOf(annotation, 'Rect')!.replace(/(\d) (?=[-\d])/g, '$1,')) as number[]);
/** Corners of the marked areas, as left, bottom, right and top. */
const areasOf = (annotation: PDFDict): number[][] => {
  const all = JSON.parse(entryOf(annotation, 'QuadPoints')!.replace(/(\d) (?=[-\d])/g, '$1,')) as number[];
  return Array.from({ length: all.length / 8 }, (_, i) => [all[8 * i]!, all[8 * i + 5]!, all[8 * i + 2]!, all[8 * i + 1]!]);
};
const drawingOf = (annotation: PDFDict): string => Buffer.from(streamBytes(annotation.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream))!).toString('latin1');
/** Both must be the same: what the editor shows and what it saves. */
const each = ({ shown, file }: Changed, check: (annotations: PDFDict[], doc: PDFDocument) => void): void => [shown, file].forEach((doc) => check(annotationsOf(doc), doc));
const expectArea = (actual: readonly number[] | undefined, expected: readonly number[], tolerance = 0.06): void => expected.forEach((value, i) => expect(Math.abs(actual![i]! - value), `${String(actual)} instead of ${String(expected)}`).toBeLessThan(tolerance));

describe('a marking', () => {
  it('moves with the block that it is in', async () => {
    const kinds = ['Highlight', 'Underline', 'Squiggly', 'StrikeOut', 'Redact'];
    const doc = await pageWithNotes((tools) => kinds.map((kind) => marking(tools, kind, [WORDS], { AP: { N: tools.drawing(`% ${kind}`, 30, 12) } })));
    const result = await changed(doc, moved('words', { dx: 20, dy: -50 }));
    each(result, (annotations) => {
      for (const [i, annotation] of annotations.entries()) {
        expectArea(areasOf(annotation)[0], [WORDS[0] + 20, WORDS[1] - 50, WORDS[2] + 20, WORDS[3] - 50]);
        // It still looks the way its app drew it.
        expect(drawingOf(annotation)).toBe(`% ${kinds[i]}`);
      }
    });
    expect(result.notes.map(({ box }) => [Math.round(box.x), Math.round(box.y)])).toEqual(kinds.map(() => [Math.round(WORDS[0] + 20), Math.round(792 - WORDS[3] + 50)]));
  });

  it('moves with words that other words push away', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [WORDS], { AP: { N: tools.drawing('% own', 30, 12) } })]);
    const shift = wide('Quite a few ') - wide('Some ');
    each(await changed(doc, retyped('Some', 'Quite a few')), ([annotation]) => {
      expectArea(areasOf(annotation!)[0], [WORDS[0] + shift, WORDS[1], WORDS[2] + shift, WORDS[3]]);
      expect(drawingOf(annotation!)).toBe('% own');
    });
  });

  it('grows with what is typed into its words', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [WORDS], { CA: 0.5, AP: { N: tools.drawing('% own', 30, 12) } })]);
    const result = await changed(doc, retyped('words', 'wonderful words'));
    const area = [WORDS[0], WORDS[1], WORDS[0] + wide('wonderful words'), WORDS[3]];
    each(result, ([annotation]) => {
      expectArea(areasOf(annotation!)[0], area);
      // It is drawn anew, in its own colour, and mixes with the page like the ink of a marker.
      const numbers = drawingOf(annotation!).match(/[-\d.]+/g)!.map(Number);
      expect(numbers.slice(0, 3)).toEqual([1, 0.8, 0]);
      expectArea(numbers.slice(3, 7), [area[0]!, area[1]!, area[2]! - area[0]!, area[3]! - area[1]!]);
      const states = annotation!.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'), PDFStream).dict.lookup(PDFName.of('Resources'), PDFDict).lookup(PDFName.of('ExtGState'), PDFDict);
      expect(String(states)).toMatch(/\/BM \/Multiply/);
      expect(String(states)).toMatch(/\/ca 0\.5/);
    });
    expect(result.notes[0]!.box.w).toBeCloseTo(wide('wonderful words'), 1);
  });

  it('shrinks with words that are deleted, and stays on words that take their place', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Underline', [around('Some ', 'words of')])]);
    each(await changed(doc, retyped(' of', '')), ([annotation]) => expectArea(areasOf(annotation!)[0], WORDS));
    each(await changed(doc, retyped('words of', 'pictures on')), ([annotation]) => expectArea(areasOf(annotation!)[0], around('Some ', 'pictures on')));
    // What was not marked does not become marked.
    each(await changed(doc, retyped('Some words', 'Words')), ([annotation]) => expectArea(areasOf(annotation!)[0], around('Words ', 'of')));
  });

  it('goes with the last of its words, and takes what people wrote about them along', async () => {
    const make = ({ note, ...tools }: NoteTools): unknown[] => {
      const root = marking({ note, ...tools }, 'Highlight', [WORDS], { Contents: text('a secret') });
      return [root, note('Popup', [400, 600, 500, 700], { Parent: root }), note('Text', [0, 0, 20, 20], { IRT: root, Contents: text('another secret'), F: 30 }), marking({ note, ...tools }, 'Underline', [around('Some words of the ', 'page')])];
    };
    for (const [change, left] of [[retyped('words ', ''), ['Underline']], [moved('words', { deleted: true }), []]] as const) {
      const result = await changed(await pageWithNotes(make), change);
      expect(result.notes.map(({ kind }) => kind)).toEqual(left.map((kind) => kind.toLowerCase()));
      each(result, (_, doc) => expect(kindsOf(doc)).toEqual(left));
      expect(await plainText(result.file.bytes)).not.toContain('secret');
    }
  });

  it('takes its window and the answers to it along', async () => {
    const doc = await pageWithNotes((tools) => {
      const root = marking(tools, 'Highlight', [WORDS], { Contents: text('Right?') });
      return [root, tools.note('Popup', [400, 600, 500, 700], { Parent: root }), tools.note('Text', WORDS, { IRT: root, Contents: text('Yes'), F: 30 })];
    });
    const [, window, answer] = rects((await changed(doc, moved('words', { dx: 20, dy: -50 }))).file);
    expectArea(window, [420, 550, 520, 650]);
    expectArea(answer, [WORDS[0] + 20, WORDS[1] - 50, WORDS[2] + 20, WORDS[3] - 50]);
  });

  it('takes the place for new words along that is one with it', async () => {
    const doc = await pageWithNotes((tools) => {
      const caret = tools.note('Caret', [WORDS[2], 695, WORDS[2] + 6, 701], { Contents: text('letters') });
      return [caret, marking(tools, 'StrikeOut', [WORDS], { IRT: caret, RT: 'Group' })];
    });
    const shift = wide('wonderful ');
    const result = await changed(doc, retyped('words', 'wonderful words'));
    expectArea(rects(result.file)[0], [WORDS[2] + shift, 695, WORDS[2] + 6 + shift, 701]);
    expect(result.notes.map(({ kind }) => kind)).toEqual(['insertion']);
  });

  it('stays exactly as it is when something else changes', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [WORDS], { AP: { N: tools.drawing('% own', 30, 12) } }), tools.note('Square', [60, 600, 400, 760])], { content: 'BT /F1 12 Tf 72 700 Td (Some words of the page) Tj 0 -40 Td (Another line) Tj ET' });
    const before = annotationsOf(doc).map((annotation) => ['Rect', 'QuadPoints'].map((key) => entryOf(annotation, key)));
    for (const change of [retyped('Another', 'One more'), moved('Another', { dx: 5 }), retyped('page', 'sheet')]) {
      each(await changed(doc, change), (annotations) => {
        expect(annotations.map((annotation) => ['Rect', 'QuadPoints'].map((key) => entryOf(annotation, key)))).toEqual(before);
        expect(drawingOf(annotations[0]!)).toBe('% own');
      });
    }
  });

  it('keeps its other parts when only one of its texts changes', async () => {
    // One marking across two paragraphs, of which one changes.
    const [above, below] = [around('Some ', 'words of the page'), around('', 'Another line', 660)];
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [above, below])], { content: 'BT /F1 12 Tf 72 700 Td (Some words of the page) Tj 0 -40 Td (Another line) Tj ET' });
    each(await changed(doc, retyped('Another', 'One more')), ([annotation], result) => {
      const areas = areasOf(annotation!);
      expect(areas).toHaveLength(2);
      expectArea(areas[0], above);
      expectArea(areas[1], around('', 'One more line', 660));
      expectArea(rects(result)[0], [X, 657, above[2], 709]);
    });
    each(await changed(doc, moved('Another', { deleted: true })), ([annotation]) => {
      expect(areasOf(annotation!)).toHaveLength(1);
      expectArea(areasOf(annotation!)[0], above);
    });
  });

  it('follows its words to other lines', async () => {
    const lines = ['This agreement is made between the landlord and the tenant named', 'below, who have read all of it and accept every one of its terms', 'without exception.'];
    const content = `BT /F1 12 Tf 14 TL 72 700 Td ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
    const marks: Corners[] = [[X + wide('This agreement is made between the landlord and the '), 697, X + wide(lines[0]!), 709], [X, 683, X + wide('below'), 695]];
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', marks, { AP: { N: tools.drawing('% own', 30, 12) } })], { content });
    // "tenant named" goes to the second line, to "below".
    const result = await changed(doc, retyped('agreement', 'agreement of the year'));
    each(result, ([annotation]) => {
      const areas = areasOf(annotation!);
      expect(areas).toHaveLength(1);
      expect(areas[0]![1]).toBeCloseTo(683, 1);
      expectArea(areas[0], [X, 683, X + wide('tenant named below'), 695], 1.5);
    });
    expect(result.notes[0]!.shape.areas).toHaveLength(1);
  });

  it('follows text that runs upwards', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [[291, 100 + wide('Some '), 303, 100 + wide('Some words')]])], { content: 'BT /F1 12 Tf 0 1 -1 0 300 100 Tm (Some words of the page) Tj ET' });
    const shift = wide('Quite a few ') - wide('Some ');
    each(await changed(doc, retyped('Some', 'Quite a few')), ([annotation]) => expectArea(areasOf(annotation!)[0], [291, 100 + wide('Some ') + shift, 303, 100 + wide('Some words') + shift]));
  });

  it('stays visible while its text is drawn by someone else', async () => {
    const doc = await pageWithNotes((tools) => [marking(tools, 'Highlight', [WORDS])]);
    const isLifted = (make: (page: PageText) => PageChanges) => (page: PageText): PageChanges => ({ blocks: make(page).blocks!.map((change) => ({ ...change, isLifted: true })) });
    for (const [change, area] of [
      [retyped('words', 'wonderful words'), around('Some ', 'wonderful words')],
      [moved('words', { dx: 20, dy: -50 }), WORDS.map((v, i) => v + (i % 2 ? -50 : 20))],
      [moved('words', {}), WORDS],
    ] as const) {
      const { shown } = await changed(doc, isLifted(change));
      expect(await plainText(await shown.save())).not.toMatch(/Some|words/);
      expectArea(areasOf(annotationsOf(shown)[0]!)[0], area);
    }
  });

  it('can be a slanted one, which only moves', async () => {
    const [c, s] = [Math.cos(0.5), Math.sin(0.5)];
    const corner = (x: number, y: number): number[] => [200 + x * c - y * s, 300 + x * s + y * c].map((v) => Math.round(v * 100) / 100);
    const points = [corner(0, 9), corner(60, 9), corner(0, -3), corner(60, -3)].flat();
    const doc = await pageWithNotes(({ note }) => [note('Highlight', [190, 290, 270, 350], { QuadPoints: points })], { content: `BT /F1 12 Tf ${c} ${s} ${-s} ${c} 200 300 Tm (Some words of the page) Tj ET` });
    each(await changed(doc, moved('words', { dx: 10, dy: 20 })), ([annotation]) => expectArea(JSON.parse(entryOf(annotation!, 'QuadPoints')!.replace(/(\d) (?=[-\d])/g, '$1,')) as number[], points.map((v, i) => v + (i % 2 ? 20 : 10))));
  });
});

describe('a link', () => {
  const link = (tools: NoteTools, areas: Corners[], more: Entries = {}) => marking(tools, 'Link', areas, { Border: [0, 0, 0], A: { S: 'URI', URI: text('https://example.com') }, ...more });

  it('stays on words that take the place of its own', async () => {
    const doc = await pageWithNotes((tools) => [link(tools, [WORDS])]);
    each(await changed(doc, retyped('words', 'pictures')), (_, result) => expectArea(rects(result)[0], around('Some ', 'pictures')));
  });

  it('is on every line that its words are on, and on nothing else', async () => {
    const lines = ['This agreement is made between the landlord and the tenant named', 'below, who have read all of it and accept every one of its terms', 'without exception.'];
    const content = `BT /F1 12 Tf 14 TL 72 700 Td ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
    const marks: Corners[] = [[X + wide('This agreement is made between the landlord and the '), 697, X + wide(lines[0]!), 709], [X, 683, X + wide('below'), 695]];
    const doc = await pageWithNotes((tools) => [link(tools, marks)], { content });
    const onOne = await changed(doc, retyped('agreement', 'agreement of the year'));
    each(onOne, (_, result) => {
      expect(rects(result)).toHaveLength(1);
      expectArea(rects(result)[0], [X, 683, X + wide('tenant named below'), 695], 1.5);
    });
    // The other way round: words on one line now need two.
    const single = await pageWithNotes((tools) => [link(tools, [[X + wide('This agreement is made '), 697, X + wide('This agreement is made between the landlord and the tenant'), 709]])], { content });
    const onTwo = await changed(single, retyped('agreement', 'agreement of the year'));
    each(onTwo, (annotations, result) => {
      const found = rects(result).sort((a, b) => b[1]! - a[1]!);
      expect(found).toHaveLength(2);
      expectArea(found[0], [X + wide('This agreement of the year is made '), 697, X + wide('This agreement of the year is made between the landlord and the'), 709], 1.5);
      expectArea(found[1], [X, 683, X + wide('tenant'), 695], 1.5);
      for (const annotation of annotations) expect(entryOf(annotation, 'A')).toContain('example.com');
    });
    // For the editor this is still the link that it knows.
    const [before] = await notesOn(single) as [NoteInfo];
    expect(onTwo.notes).toHaveLength(1);
    expect(onTwo.notes[0]).toMatchObject({ id: before.id, kind: 'link', url: 'https://example.com', grip: 'none' });
    expect(onTwo.notes[0]!.shape.areas).toHaveLength(2);
  });

  it('keeps its size if it is a button, as long as its text fits', async () => {
    const button: Corners = [WORDS[0] - 20, 680, WORDS[2] + 60, 725];
    const doc = await pageWithNotes((tools) => [link(tools, [button])], { content: `BT /F1 12 Tf ${WORDS[0]} 700 Td (words) Tj ET` });
    each(await changed(doc, retyped('words', 'pictures')), (_, result) => expectArea(rects(result)[0], button));
    each(await changed(doc, moved('words', { dx: 5, dy: 7 })), (_, result) => expectArea(rects(result)[0], button.map((v, i) => v + (i % 2 ? 7 : 5))));
    const longer = 'words that need much more room';
    each(await changed(doc, retyped('words', longer)), (_, result) => expect(rects(result)[0]![2]).toBeGreaterThan(WORDS[0] + wide(longer)));
  });

  it('goes where its picture goes', async () => {
    const doc = await pageWithNotes((tools) => [link(tools, [[100, 500, 200, 560]]), link(tools, [[90, 400, 400, 600]])], {
      content: 'q 100 0 0 60 100 500 cm BI /W 1 /H 1 /CS /G /BPC 8 ID  EI Q BT /F1 12 Tf 72 700 Td (Some words of the page) Tj ET',
    });
    const picture = (change: Omit<ImageChange, 'id'>) => ({ images }: PageText): PageChanges => ({ images: [{ id: images[0]!.id, ...change }] });
    each(await changed(doc, picture({ matrix: [50, 0, 0, 30, 300, 100] })), (_, result) => {
      expectArea(rects(result)[0], [300, 100, 350, 130]);
      // The other one is much larger than the picture, so it belongs to something else.
      expectArea(rects(result)[1], [90, 400, 400, 600]);
    });
    each(await changed(doc, picture({ deleted: true })), (_, result) => expect(rects(result)).toEqual([[90, 400, 400, 600]]));
    each(await changed(doc, picture({ opacity: 0.5 })), (_, result) => expectArea(rects(result)[0], [100, 500, 200, 560]));
  });

  it('stays where someone has put it', async () => {
    const doc = await pageWithNotes((tools) => [link(tools, [WORDS])]);
    // That is where its words were once, but now there are none.
    const area = { x: 80, y: 80, w: 60, h: 20 };
    for (const change of [{ dx: 50, dy: -100 }, { deleted: true }]) {
      const result = await changed(doc, (page) => ({ ...moved('words', change)(page), notes: [{ id: page.notes[0]!.id, area }] }));
      each(result, (_, file) => expectArea(rects(file)[0], [80, 692, 140, 712]));
      expect(result.notes.map(({ box }) => box)).toEqual([area]);
    }
  });

  it('opens its new address on every line that it is on', async () => {
    const lines = ['This agreement is made between the landlord and the tenant named', 'below, who have read all of it and accept every one of its terms', 'without exception.'];
    const content = `BT /F1 12 Tf 14 TL 72 700 Td ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
    const doc = await pageWithNotes((tools) => [link(tools, [[X + wide('This agreement is made '), 697, X + wide('This agreement is made between the landlord and the tenant'), 709]])], { content });
    each(await changed(doc, (page) => ({ ...retyped('agreement', 'agreement of the year')(page), notes: [{ id: page.notes[0]!.id, url: 'new.example' }] })), (annotations) => {
      expect(annotations.map((annotation) => /new\.example/.test(entryOf(annotation, 'A')!))).toEqual([true, true]);
    });
  });

  it('goes with the last of its words', async () => {
    const doc = await pageWithNotes((tools) => [link(tools, [WORDS]), link(tools, [around('Some words of the ', 'page')])]);
    const result = await changed(doc, retyped('words ', ''));
    each(result, (annotations) => expect(annotations).toHaveLength(1));
    expect(result.notes).toHaveLength(1);
  });
});
