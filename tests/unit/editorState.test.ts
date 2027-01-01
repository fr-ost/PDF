/** What was changed in the editor, undo and redo, fonts for bold and italic text, find and replace. */
import { describe, expect, it } from 'vitest';
import { EMPTY_EDITS, changesOf, hasChanges, isSameBelow, withBlock, withImage, withObject, withoutObject } from '@/features/editor/edits';
import { findAll } from '@/features/editor/findText';
import { familiesOf, isBold, isItalic, standInNote, withFace, withFamily } from '@/features/editor/fontChoice';
import { emptyHistory, record, redo, undo } from '@/features/editor/history';
import { original } from '../helpers/editing';
import type { EditorObject } from '@/pdf/engines/annotations';
import { FontBook, type PageFonts } from '@/pdf/text/metrics';
import type { BlockInfo, FontInfo, StyleInfo } from '@/pdf/text/model';

const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
const block = (id: string, text: string): BlockInfo => ({
  id, cos: 1, sin: 0, align: 'left', left: 0, right: 100, open: true, leading: 12, styles: [look()], space: 0.25, editable: true,
  chars: [...text].map((c, i) => ({ text: c, s: i * 5, width: 5, style: 0 })), lines: [{ t: 0, s0: 0, s1: text.length * 5, from: 0, to: text.length, end: 'break' }],
});
const box = (id: string, page = 0): EditorObject => ({ id, page, type: 'rect', x: 0, y: 0, w: 1, h: 1, stroke: null, strokeWidth: 0, fill: '#ffffff', opacity: 1 });

describe('the changes of a document', () => {
  const hello = block('b1', 'Hello');

  it('are kept for every page', () => {
    const moved = withBlock(EMPTY_EDITS, 2, hello, { dx: 5, dy: 0 });
    const both = withImage(moved, 2, 'i1', { deleted: true });
    expect(changesOf(both.pages[2])).toEqual({ blocks: [{ id: 'b1', dx: 5, dy: 0 }], images: [{ id: 'i1', deleted: true }], notes: [], fields: {} });
    expect(changesOf(both.pages[0])).toEqual({ blocks: [], images: [], notes: [], fields: {} });
    expect(hasChanges(EMPTY_EDITS)).toBe(false);
    expect(hasChanges(both)).toBe(true);
  });

  it('are gone when everything is as it was', () => {
    const start = original(hello);
    const typed = withBlock(EMPTY_EDITS, 0, hello, { edit: { ...start, chars: [...start.chars, { text: '!', style: 0 }] } });
    expect(hasChanges(typed)).toBe(true);
    const back = withBlock(typed, 0, hello, { edit: { ...start, styles: [...start.styles, look({ size: 99 })] } });
    expect(back).toEqual(EMPTY_EDITS);
    expect(withBlock(withBlock(EMPTY_EDITS, 0, hello, { dx: 3, dy: 1 }), 0, hello, { dx: 0, dy: 0 })).toEqual(EMPTY_EDITS);
    expect(hasChanges(withBlock(EMPTY_EDITS, 0, hello, { edit: { ...start, align: 'right' } }))).toBe(true);
    expect(withImage(withImage(EMPTY_EDITS, 0, 'i1', { opacity: 0.5 }), 0, 'i1', { opacity: undefined })).toEqual(EMPTY_EDITS);
  });

  it('add up', () => {
    const start = original(hello);
    const edit = { ...start, chars: start.chars.slice(1) };
    const both = withBlock(withBlock(EMPTY_EDITS, 0, hello, { edit }), 0, hello, { dx: 1, dy: 2 });
    expect(changesOf(both.pages[0]).blocks).toEqual([{ id: 'b1', edit, dx: 1, dy: 2 }]);
  });

  it('delete a text that has no letters left', () => {
    const start = original(hello);
    const blank = withBlock(EMPTY_EDITS, 0, hello, { edit: { ...start, chars: [{ text: ' ', style: 0 }] } });
    expect(changesOf(blank.pages[0]).blocks).toEqual([{ id: 'b1', deleted: true }]);
  });

  it('keep the place of a text without letters as long as someone may go on typing there', () => {
    const blank = withBlock(withBlock(EMPTY_EDITS, 0, hello, { dx: 5, dy: 2 }), 0, hello, { edit: { ...original(hello), chars: [] } });
    expect(changesOf(blank.pages[0], { block: 'b1' }).blocks).toEqual([{ id: 'b1', dx: 5, dy: 2, deleted: true, isLifted: true }]);
    expect(changesOf(blank.pages[0]).blocks).toEqual([{ id: 'b1', deleted: true }]);
  });

  it('can leave out something that is shown separately', () => {
    const both = withImage(withBlock(EMPTY_EDITS, 0, hello, { dx: 5, dy: 0 }), 0, 'i1', { opacity: 0.5 });
    const lifted = changesOf(both.pages[0], { block: 'b1' });
    expect(lifted).toEqual({ blocks: [{ id: 'b1', dx: 5, dy: 0, isLifted: true }], images: [{ id: 'i1', opacity: 0.5 }], notes: [], fields: {} });
    expect(changesOf(undefined, { image: 'i2' })).toEqual({ blocks: [], images: [{ id: 'i2', isLifted: true }], notes: [], fields: {} });
    // The rest of the page stays the same while that changes.
    const moved = withBlock(both, 0, hello, { dx: 9, dy: 0 });
    expect(isSameBelow(lifted, changesOf(moved.pages[0], { block: 'b1' }))).toBe(true);
    expect(isSameBelow(lifted, changesOf(withBlock(both, 0, hello, { dx: 0, dy: 0 }).pages[0], { block: 'b1' }))).toBe(true);
    expect(isSameBelow(lifted, changesOf(moved.pages[0], { image: 'i1' }))).toBe(false);
    expect(isSameBelow(lifted, changesOf(withImage(moved, 0, 'i1', { opacity: 0.4 }).pages[0], { block: 'b1' }))).toBe(false);
  });

  it('keep the order of what was added', () => {
    let edits = withObject(withObject(EMPTY_EDITS, box('a')), box('b'));
    edits = withObject(edits, { ...box('a'), opacity: 0.5 });
    expect(edits.objects.map(({ id, opacity }) => [id, opacity])).toEqual([['a', 0.5], ['b', 1]]);
    expect(withoutObject(edits, 'a').objects.map(({ id }) => id)).toEqual(['b']);
  });
});

describe('undo', () => {
  it('goes back and forth', () => {
    let history = emptyHistory('a');
    history = record(history, 'b', undefined, 0);
    history = record(history, 'c', undefined, 0);
    expect(undo(history).present).toBe('b');
    expect(undo(undo(undo(history))).present).toBe('a');
    expect(redo(undo(history)).present).toBe('c');
    expect(redo(record(undo(history), 'x', undefined, 0)).present).toBe('x');
  });

  it('takes back what was typed without a pause in one step', () => {
    let history = emptyHistory('');
    history = record(history, 'a', 'text 1', 1000);
    history = record(history, 'ab', 'text 1', 1500);
    history = record(history, 'abc', 'text 1', 2100);
    history = record(history, 'abcd', 'text 1', 9000);
    expect(undo(history).present).toBe('abc');
    expect(undo(undo(history)).present).toBe('');
    expect(undo(record(history, 'other', 'text 2', 9001)).present).toBe('abcd');
  });

  it('does not add to a step that was taken back', () => {
    let history = record(emptyHistory(''), 'a', 'text 1', 1000);
    history = record(undo(history), 'b', 'text 1', 1001);
    expect(undo(history).present).toBe('');
  });

  it('forgets steps that changed nothing', () => {
    const history = record(record(emptyHistory('a'), 'b', 'drag', 0), 'a', 'drag', 5);
    expect(history.past).toEqual([]);
    expect(record(emptyHistory('a'), 'a', undefined, 0).past).toEqual([]);
  });
});

describe('fonts', () => {
  const font = (id: string, extra: Partial<FontInfo> = {}, letters = 'abcABC'): FontInfo => ({
    id, family: 'Calibri', bold: false, italic: false, serif: false, mono: false, ascent: 0.9, descent: -0.2, widths: new Map([...letters].map((c) => [c, 0.5])), substitute: 'unique-sans-regular', isClose: true, ...extra,
  });
  const faces = ['arimo', 'unique-sans'].flatMap((family) =>
    [['regular', {}], ['bold', { bold: true }], ['italic', { italic: true }], ['bolditalic', { bold: true, italic: true }]].map(([name, extra]) =>
      font(`${family}-${name as string}`, { family: family === 'arimo' ? 'Arimo' : 'Unique Sans', bundled: true, substitute: `${family}-${name as string}`, ...(extra as object) }, 'abcABCé')),
  );
  const page = (...fonts: FontInfo[]): PageFonts => {
    const book = new FontBook();
    book.add([...fonts, ...faces]);
    return book.page(fonts.map(({ id }) => id));
  };

  it('take the bold font of the same family on the page', () => {
    const fonts = page(font('F1'), font('F2', { bold: true }));
    expect(withFace(look(), fonts, 'ab', { bold: true })).toEqual({ font: 'F2', heavy: undefined, slant: 0 });
    expect(withFace(look({ font: 'F2' }), fonts, 'ab', { bold: false })).toEqual({ font: 'F1', heavy: undefined, slant: 0 });
  });

  it('take the bundled one when that lacks letters', () => {
    const fonts = page(font('F1'), font('F2', { bold: true }, 'a'));
    expect(withFace(look(), fonts, 'ab', { bold: true }).font).toBe('unique-sans-bold');
    expect(withFace(look(), fonts, 'aa', { bold: true }).font).toBe('F2');
  });

  it('thicken and slant letters of fonts that have no lookalike', () => {
    const fonts = page(font('F1', { family: 'Fancy', substitute: 'arimo-regular', isClose: false }));
    const bold = withFace(look(), fonts, 'ab', { bold: true });
    expect(bold).toEqual({ font: 'F1', heavy: true, slant: 0 });
    const both = withFace({ ...look(), ...bold } as StyleInfo, fonts, 'ab', { italic: true });
    expect(both).toMatchObject({ font: 'F1', heavy: true });
    expect(both.slant).toBeGreaterThan(0.1);
    expect([isBold({ ...look(), ...both } as StyleInfo, fonts), isItalic({ ...look(), ...both } as StyleInfo, fonts)]).toEqual([true, true]);
    expect(withFace({ ...look(), ...both } as StyleInfo, fonts, 'ab', { bold: false, italic: false })).toEqual({ font: 'F1', heavy: undefined, slant: 0 });
  });

  it('take the most similar one when bold letters should be light', () => {
    const fonts = page(font('F1', { family: 'Fancy', bold: true, substitute: 'arimo-bold', isClose: false }));
    expect(withFace(look(), fonts, 'ab', { bold: false })).toEqual({ font: 'arimo-regular', heavy: undefined, slant: 0 });
  });

  it('keep bold and italic in another family', () => {
    const fonts = page(font('F1'), font('F3', { family: 'Fancy' }));
    const [arimo] = familiesOf(faces);
    expect(withFamily(look({ font: 'unique-sans-bolditalic' }), fonts, 'ab', arimo!)).toEqual({ font: 'arimo-bolditalic', heavy: undefined, slant: 0 });
    const fancy = familiesOf([font('F3', { family: 'Fancy' })])[0]!;
    expect(withFamily(look({ font: 'unique-sans-bold' }), fonts, 'ab', fancy)).toEqual({ font: 'F3', heavy: true, slant: 0 });
  });

  it('say why letters come from another one', () => {
    const fonts = page(font('F1'), font('F2', { family: 'Loma' }, 'กข'));
    expect(standInNote(fonts, 'F1', 'unique-sans-regular')).toBe('This PDF contains only the letters of Calibri that it needed so far. The missing ones are written in Unique Sans, the closest font that comes with Unique PDF.');
    // Someone chose a font for Thai words that does not have such letters.
    expect(standInNote(fonts, 'arimo-regular', 'F2')).toBe('Arimo doesn’t have all of these letters. The missing ones are written in Loma, a font of this PDF.');
    expect(standInNote(fonts, 'arimo-regular', 'unique-sans-regular')).toBe('Arimo doesn’t have all of these letters. The missing ones are written in Unique Sans, the closest font that comes with Unique PDF.');
  });

  it('are listed by family', () => {
    const families = familiesOf([font('F1'), font('F2', { bold: true }), font('F3', { family: 'Fancy' }), font('F4', { family: 'calibri', italic: true }), font('V', { vertical: true })]);
    expect(families.map(({ name, faces: list }) => [name, list.map(({ id }) => id)])).toEqual([['Calibri', ['F1', 'F2', 'F4']], ['Fancy', ['F3']]]);
  });
});

describe('find', () => {
  it('finds every occurrence, whatever the case', () => {
    expect(findAll('The theme of the day', 'the')).toEqual([[0, 3], [4, 7], [13, 16]]);
    expect(findAll('The theme of the day', 'the', { matchCase: true })).toEqual([[4, 7], [13, 16]]);
    expect(findAll('The theme of the day', 'the', { wholeWords: true })).toEqual([[0, 3], [13, 16]]);
    expect(findAll('abc', '')).toEqual([]);
    expect(findAll('aaaa', 'aa')).toEqual([[0, 2], [2, 4]]);
  });

  it('takes special characters literally', () => {
    expect(findAll('1+1 (one) [a]*', '(one)')).toEqual([[4, 9]]);
    expect(findAll('1+1', '1+1')).toEqual([[0, 3]]);
    expect(findAll('100% \\d', '\\d')).toEqual([[5, 7]]);
  });

  it('does not care about typographic variants', () => {
    expect(findAll('It’s “fine” – really', 'it\'s "fine" - really')).toEqual([[0, 20]]);
    expect(findAll('a\u00a0b\nc', 'a b c')).toEqual([[0, 5]]);
  });

  it('knows words in every script', () => {
    expect(findAll('Äpfel sind keine Äpfel.', 'äpfel', { wholeWords: true })).toEqual([[0, 5], [17, 22]]);
    expect(findAll('Größe', 'öß', { wholeWords: true })).toEqual([]);
    expect(findAll('İstanbul x', 'x')).toEqual([[9, 10]]);
  });
});
