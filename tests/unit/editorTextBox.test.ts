/** Where the editor shows a text box while it is changed, compared with where the file has it then. */
import { describe, expect, it } from 'vitest';
import { PDFHexString, type PDFDocument } from '@cantoo/pdf-lib';
import { Editor, type Item } from '@/features/editor/editor';
import { changesOf } from '@/features/editor/edits';
import type { Area } from '@/pdf/engines/annotations';
import { applyMatrix } from '@/pdf/matrix';
import type { NoteInfo } from '@/pdf/notes/model';
import { pageWithNotes, type NoteTools } from '../helpers/notes';
import { openForEditing } from '../helpers/openDocument';
import { helvetica } from '../helpers/rawPdf';
import { acrobatBox, firefoxBox } from '../helpers/textBoxes';

const framed = (tools: NoteTools): unknown[] => [acrobatBox(tools, [100, 300, 216, 336], { lines: ['Please sign here ', 'and send it back.'], text: 'Please sign here and send it back.', border: 2 })];
const callout = ({ context, note, drawing }: NoteTools): unknown[] => [
  note('FreeText', [100, 300, 300, 400], {
    IT: 'FreeTextCallout', CL: [105, 305, 200, 350], RD: [100, 40, 0, 40], Contents: PDFHexString.fromText('Look here'),
    AP: { N: drawing('1 0 0 RG 1 w 5 5 m 100 50 l S 1 1 0.8 rg 100.5 40.5 99 19 re B BT /Helv 12 Tf 0 g 103 46 Td (Look here) Tj ET', 200, 100, { Resources: { Font: { Helv: helvetica(context) } } }) },
  }),
];
const BOXES: Record<string, () => Promise<PDFDocument>> = {
  'with a frame': () => pageWithNotes(framed),
  'that is as wide as its text': () => pageWithNotes((tools) => [firefoxBox(tools, [100, 340], { lines: ['A short line', 'Two'], size: 12 })]),
  'on a page that is turned': () => pageWithNotes(framed, { rotate: 90 }),
  'of a callout': () => pageWithNotes(callout),
};

const type = (editor: Editor, item: Item, change: (text: string) => string): void => {
  editor.startTyping(item, { offset: 0 });
  const text = change(editor.shown(item)!.text.chars.map((char) => char.text).join(''));
  editor.type(text, text.length);
};
/** Takes an edge of the column along, in the direction of the lines. */
const pull = (editor: Editor, item: Item, side: 'left' | 'right', by: number): void => {
  const { matrix, column } = editor.shown(item)!;
  editor.resize(item, side)(...applyMatrix(matrix, (side === 'left' ? column.s0 : column.s1) + by, 0));
  editor.drop();
};
const CHANGES: Record<string, (editor: Editor, item: Item) => void> = {
  'when nothing has changed': () => undefined,
  'with more lines': (editor, item) => type(editor, item, (text) => `${text}\nand\nmany\nmore\nof\nthem`),
  'with a longer line': (editor, item) => type(editor, item, (text) => `${text} together with some other words`),
  'with fewer letters': (editor, item) => type(editor, item, (text) => text.slice(0, 4)),
  'with larger letters': (editor, item) => {
    editor.select(item);
    editor.format(() => ({ size: 25 }));
  },
  'with its lines on the right': (editor, item) => {
    editor.select(item);
    editor.setAlign('right');
  },
  'after it was made wider': (editor, item) => pull(editor, item, 'right', 50),
  'after it was made narrower': (editor, item) => pull(editor, item, 'left', 30),
  'in another place': (editor, item) => {
    editor.drag(item)(30, -20);
    editor.drop();
  },
  'after all of that': (editor, item) => {
    for (const change of ['with more lines', 'with its lines on the right', 'after it was made wider', 'in another place']) CHANGES[change]!(editor, item);
  },
};

const near = ({ x, y, w, h }: Area): unknown => ({ x: expect.closeTo(x, 1), y: expect.closeTo(y, 1), w: expect.closeTo(w, 1), h: expect.closeTo(h, 1) });

describe.each(Object.keys(BOXES))('the box %s', (kind) => {
  it.each(Object.keys(CHANGES))('is where the file will have it %s', async (change) => {
    const document = await openForEditing(await (await BOXES[kind]!()).save({ useObjectStreams: false }));
    const { text: { notes: [original] } } = await document.read(0);
    const editor = new Editor(document, () => 0);
    const item: Item = { page: 0, kind: 'block', id: original!.block! };
    CHANGES[change]!(editor, item);
    const { area } = editor.boxOf(item)!;
    const edits = editor.state.edits.pages[0];
    const { notes, close } = await document.exact(0, changesOf(edits));
    close();
    const [exact] = notes as [NoteInfo];
    expect([area]).toEqual(exact.shape.areas!.map(near));
    expect(editor.bounds(item)).toEqual(area);
    // As soon as the page says it, it goes by that.
    editor.showNotes(0, edits, notes);
    expect(editor.boxOf(item)).toEqual({ note: exact, area: exact.shape.areas![0] });
  });
});
