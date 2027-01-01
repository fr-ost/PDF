/** What the editor does when someone types, formats, moves, deletes and takes things back. */
import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type Item } from '@/features/editor/editor';
import { changesOf } from '@/features/editor/edits';
import { withColor, withLine, withSize } from '@/features/editor/looks';
import type { PageModel } from '@/features/editor/shownText';
import { changeSize, sizesOf } from '@/features/editor/textCommands';
import { plainText } from '@/features/editor/typing';
import type { EditorObject, ImageObject, TextObject } from '@/pdf/engines/annotations';
import { FontBook } from '@/pdf/text/metrics';
import type { BlockInfo, FontInfo, ImageInfo, StyleInfo } from '@/pdf/text/model';

const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
const font = (id: string, letters: string, extra: Partial<FontInfo> = {}): FontInfo => ({
  id, family: id, bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map([...letters].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: false, ...extra,
});
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ ,.!';
const book = new FontBook();
book.add([font('F1', LETTERS), font('arimo-regular', `${LETTERS}é`, { family: 'Arimo', bundled: true })]);

const line = (id: string, text: string, t: number, extra: Partial<BlockInfo> = {}): BlockInfo => ({
  id, cos: 1, sin: 0, align: 'left', left: 100, right: 100 + text.length * 5, open: true, leading: 12, styles: [look()], space: 0.5, editable: true,
  chars: [...text].map((c, i) => ({ text: c, s: 100 + i * 5, width: 5, style: 0 })), lines: [{ t, s0: 100, s1: 100 + text.length * 5, from: 0, to: text.length, end: 'break' }], ...extra,
});
const picture: ImageInfo = { id: 'i1', matrix: [200, 0, 0, 100, 50, 300], box: [50, 300, 250, 400], width: 400, height: 200, opacity: 1 };
const model = (index: number, blocks: BlockInfo[]): PageModel => ({
  index, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page(['F1']),
  text: { box: [0, 0, 600, 800], blocks, images: [picture], fonts: ['F1'], newFonts: [], fields: [], notes: [], isScan: false },
});

const pages = [model(0, [line('b1', 'Hello world', 700), line('b2', 'Second line', 650), line('b3', 'fixed', 600, { editable: false })]), model(1, [line('b4', 'Hello again', 700)])];
const block = (id: string, page = 0): Item => ({ kind: 'block', page, id });
let editor: Editor;
let clock = 0;
beforeEach(() => {
  clock = 0;
  editor = new Editor({ pageCount: 2, page: (index) => pages[index], book, form: { calculations: [], signatures: [] } }, () => clock);
});

const textOf = (item: Item): string => plainText(editor.shown(item)!.text.chars);
const caret = (): [number, number] => [editor.state.typing!.anchor, editor.state.typing!.caret.offset];
const changes = (page = 0): ReturnType<typeof changesOf> => changesOf(editor.state.edits.pages[page]);
const objects = (): readonly EditorObject[] => editor.state.edits.objects;
const added = (): TextObject => objects()[0] as TextObject;

describe('going from one thing to the next', () => {
  const picked = (): string | undefined => editor.state.selected?.id;

  it('follows the page from top to bottom', () => {
    const seen: (string | undefined)[] = [];
    while (editor.selectNext(0, 1)) seen.push(picked());
    expect(seen).toEqual(['b1', 'b2', 'b3', 'i1']);
    // Behind the last one is the rest of the window.
    expect(picked()).toBeUndefined();
    editor.selectNext(0, -1);
    expect(picked()).toBe('i1');
  });

  it('goes on typing in the next text', () => {
    editor.startTyping(block('b1'), { offset: 3 });
    editor.selectNext(0, 1);
    expect([picked(), caret()]).toEqual(['b2', [11, 11]]);
    // No letters can be typed in this one, and none in a picture.
    editor.selectNext(0, 1);
    expect([picked(), editor.state.typing]).toEqual(['b3', undefined]);
  });
});

describe('words with letters that no font has', () => {
  /** A picture of one line: its letters reach 0.9 em above the baseline and 0.3 below it. */
  const drawn = (text: string) => ({ assetId: `picture of ${text}`, size: 10, width: 2, lettering: { text, font: 'Helvetica' as const, bold: false, italic: false, color: '#000000', room: 30, left: -0.1, height: 1.2, depth: 0.3 } });
  const shownAt = (): number[] => {
    const { x, y, w, h } = objects()[0] as ImageObject;
    return [x, y, w, h].map((v) => Math.round(v * 100) / 100);
  };

  it('change nothing at first', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello漢é😀! world', 10);
    expect(textOf(block('b1'))).toBe('Hello world');
    expect(caret()).toEqual([5, 5]);
    // The caret is at 125, and some of the page's 600 points are its margin.
    expect(editor.state.lettering).toEqual({ text: '漢é😀!', missing: ['漢', '😀'], input: { next: 'Hello漢é😀! world', caret: 10 }, room: 451 });
    // Some input methods send a text in several parts. By then, the text field is as it was.
    editor.type('Hello world', 5);
    expect(editor.state.lettering).toMatchObject({ text: '漢é😀!' });
    editor.closeLettering();
    expect(editor.state.lettering).toBeUndefined();
    expect(editor.state.canUndo).toBe(false);
  });

  it('can be written without them', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello漢é😀! world', 10);
    editor.type('Hello漢é😀! world', 10, true);
    expect(textOf(block('b1'))).toBe('Helloé! world');
    expect(caret()).toEqual([7, 7]);
    expect(editor.state.lettering).toBeUndefined();
  });

  it('become a picture at the caret', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello漢 world', 6);
    editor.addLettering(drawn('漢'));
    expect(textOf(block('b1'))).toBe('Hello world');
    // The baseline is 100 points below the top of the page.
    expect(shownAt()).toEqual([124, 91, 20, 12]);
    expect(editor.state).toMatchObject({ selected: { kind: 'object', page: 0, id: objects()[0]!.id }, typing: undefined, lettering: undefined });
    editor.undo();
    expect(objects()).toEqual([]);
    expect(editor.state.canUndo).toBe(false);
  });

  it('take the place of what was selected', () => {
    editor.startTyping(block('b1'), { offset: 11 }, 6);
    editor.type('Hello 漢', 7);
    editor.addLettering(drawn('漢'));
    expect(textOf(block('b1'))).toBe('Hello ');
    expect(shownAt()).toEqual([129, 91, 20, 12]);
    editor.undo();
    expect([textOf(block('b1')), objects().length]).toEqual(['Hello world', 0]);
  });

  it('leave no empty text behind', () => {
    editor.placeText(0, 50, 60, 200);
    editor.type('漢', 1);
    expect(editor.state.lettering).toMatchObject({ text: '漢', room: 200 });
    editor.addLettering(drawn('漢'));
    expect(objects().map(({ type }) => type)).toEqual(['image']);
    expect(editor.state.draft).toBeUndefined();
  });

  it('stay on the page', () => {
    editor.placeText(0, 590, 795);
    editor.type('漢', 1);
    // There is always some room, here a quarter of the page.
    expect(editor.state.lettering!.room).toBe(150);
    editor.addLettering(drawn('漢'));
    expect(shownAt()).toEqual([580, 788, 20, 12]);
    editor.undo();
    editor.placeText(0, 50, 60);
    editor.type('漢', 1);
    editor.addLettering({ ...drawn('漢'), width: 120 });
    expect(shownAt()).toEqual([0, expect.any(Number), 600, 6]);
  });

  it('can be changed, and stay where they are', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello漢 world', 6);
    editor.addLettering(drawn('漢'));
    const item = editor.state.selected!;
    // Twice as large. The upper left corner stays, so the baseline is at 91 + 18 now.
    editor.resize(item, 'se')(164, 115);
    editor.drop();
    expect(shownAt()).toEqual([124, 91, 40, 24]);
    expect(editor.openLettering(item)).toBe(true);
    expect(editor.state.lettering).toEqual({ text: '漢', missing: [], room: 600 });
    editor.addLettering({ ...drawn('漢字'), size: 30 });
    expect(objects()).toHaveLength(1);
    expect(objects()[0]).toMatchObject({ assetId: 'picture of 漢字', lettering: { text: '漢字' } });
    expect(shownAt()).toEqual([123, 82, 60, 36]);
    expect(editor.state).toMatchObject({ selected: item, lettering: undefined });
    editor.undo();
    expect(shownAt()).toEqual([124, 91, 40, 24]);
  });

  it('are only in pictures of them', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    expect([block('b1'), { kind: 'image', page: 0, id: 'i1' } as Item].map((item) => editor.openLettering(item))).toEqual([false, false]);
    expect(editor.state.lettering).toBeUndefined();
  });
});

describe('typing into the document', () => {
  it('changes the text itself', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello, world', 6);
    expect(textOf(block('b1'))).toBe('Hello, world');
    expect(caret()).toEqual([6, 6]);
    expect(changes().blocks).toHaveLength(1);
    expect(changes().blocks[0]!.edit!.chars.filter(({ from }) => from === undefined).map(({ text }) => text)).toEqual([',']);
  });

  it('leaves no trace when everything is as it was', () => {
    editor.startTyping(block('b1'), { offset: 11 });
    editor.type('Hello world!', 12);
    editor.type('Hello world', 11);
    expect(changes().blocks).toEqual([]);
    expect(editor.state.canUndo).toBe(false);
  });

  it('is not possible where the letters are unknown', () => {
    editor.startTyping(block('b3'), { offset: 1 });
    expect(editor.state.selected).toEqual(block('b3'));
    expect(editor.state.typing).toBeUndefined();
  });

  it('deletes a text that is empty, and can go on from there', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.type('', 0);
    expect(changes().blocks).toEqual([{ id: 'b1', deleted: true }]);
    expect(editor.shown(block('b1'))!.layout.caret({ offset: 0 }).s).toBe(100);
    editor.type('New', 3);
    expect(textOf(block('b1'))).toBe('New');
  });

  it('is taken back step by step', () => {
    editor.startTyping(block('b1'), { offset: 11 });
    editor.type('Hello world!', 12);
    editor.type('Hello world!!', 13);
    clock = 5000;
    editor.type('Hello world!!?'.replace('?', '.'), 14);
    editor.undo();
    expect(textOf(block('b1'))).toBe('Hello world!!');
    expect(caret()).toEqual([13, 13]);
    editor.undo();
    expect(textOf(block('b1'))).toBe('Hello world');
    expect(caret()).toEqual([11, 11]);
    editor.redo();
    editor.redo();
    expect(textOf(block('b1'))).toBe('Hello world!!.');
    expect(caret()).toEqual([14, 14]);
  });

  it('starts a new step after the caret was moved', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.type('AHello world', 1);
    editor.setCaret(12, { offset: 12 });
    editor.type('AHello worldB', 13);
    editor.undo();
    expect(textOf(block('b1'))).toBe('AHello world');
  });
});

describe('the caret', () => {
  it('goes up and down and keeps its distance', () => {
    editor.placeText(0, 50, 50);
    editor.type('abcdef\nab\nabcdef', 5);
    editor.setCaret(5, { offset: 5 });
    editor.moveCaret('down', false);
    expect(caret()).toEqual([9, 9]);
    editor.moveCaret('down', false);
    expect(caret()).toEqual([15, 15]);
    editor.moveCaret('up', true);
    expect(caret()).toEqual([15, 9]);
  });

  it('goes to the ends of the line and of the text', () => {
    editor.placeText(0, 50, 50);
    editor.type('abcdef\nabc', 9);
    editor.moveCaret('lineStart', false);
    expect(caret()).toEqual([7, 7]);
    editor.moveCaret('lineEnd', true);
    expect(caret()).toEqual([7, 10]);
    editor.moveCaret('start', false);
    expect(caret()).toEqual([0, 0]);
    editor.moveCaret('end', true);
    expect(caret()).toEqual([0, 10]);
  });
});

describe('formatting', () => {
  it('applies to the selected letters', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.setCaret(0, { offset: 5 });
    editor.format((style) => withColor(style, '#ff0000'));
    const { chars, styles } = editor.shown(block('b1'))!.text;
    expect(chars.map((char) => styles[char.style]!.color)).toEqual([...Array<string>(5).fill('#ff0000'), ...Array<string>(6).fill('#000000')]);
    expect(caret()).toEqual([0, 5]);
  });

  it('applies to the whole text when it is selected as an object', () => {
    editor.select(block('b1'));
    editor.format((style) => withSize(style, 20));
    expect(new Set(editor.shown(block('b1'))!.text.chars.map((char) => char.style)).size).toBe(1);
    expect(editor.looks().map(({ size }) => size)).toEqual([20]);
  });

  it('applies to the whole text when there is only a caret', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.format((style) => withSize(style, 20));
    editor.format((style) => withColor(style, '#ff0000'));
    const looks = (): unknown[] => editor.shown(block('b1'))!.text.chars.map((char) => editor.shown(block('b1'))!.text.styles[char.style]);
    expect(looks()).toEqual(Array(11).fill(expect.objectContaining({ size: 20, color: '#ff0000' })));
    expect(caret()).toEqual([5, 5]);
    editor.type('Hello, world', 6);
    expect(looks()).toEqual(Array(12).fill(expect.objectContaining({ size: 20, color: '#ff0000' })));
  });

  it('shows the looks of the whole text then', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.setCaret(0, { offset: 5 });
    editor.format((style) => withColor(style, '#ff0000'));
    editor.setCaret(2, { offset: 2 });
    expect(editor.looks().map(({ color }) => color)).toEqual(['#ff0000', '#000000']);
    expect(editor.looks(true).map(({ color }) => color)).toEqual(['#ff0000']);
  });

  it('applies to what is typed next when a shortcut is used', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.format((style) => withColor(style, '#ff0000'), true);
    // From then on, the buttons are for it as well.
    editor.format((style) => withLine(style, 'underline', true));
    expect(changes().blocks).toEqual([]);
    expect(editor.looks()).toMatchObject([{ color: '#ff0000', underline: { color: '#ff0000' } }]);
    editor.type('HelloX world', 6);
    editor.type('HelloXY world', 7);
    const { chars, styles } = editor.shown(block('b1'))!.text;
    expect(chars.map((char) => (styles[char.style]!.color === '#ff0000' ? char.text : '')).join('')).toBe('XY');
    editor.setCaret(0, { offset: 0 });
    expect(editor.looks(true)).toMatchObject([{ color: '#000000' }]);
  });

  it('keeps raised letters smaller than the others', () => {
    // A note's number behind a word.
    const note = line('b1', 'Hello', 700, { styles: [look(), look({ size: 6, rise: 3 })] });
    note.chars[4] = { ...note.chars[4]!, style: 1 };
    editor = new Editor({ pageCount: 1, page: () => model(0, [note]), book, form: { calculations: [], signatures: [] } }, () => clock);
    const sizes = (): number[][] => editor.looks().map(({ size, rise }) => [size, rise]);
    editor.startTyping(block('b1'), { offset: 0 });
    expect(sizesOf(editor.looks())).toEqual([10]);
    changeSize(editor, () => 20);
    expect(sizes()).toEqual([[20, 0], [12, 6]]);
    editor.setCaret(4, { offset: 5 });
    expect(sizesOf(editor.looks())).toEqual([12]);
    changeSize(editor, () => 8);
    expect(sizes()).toEqual([[8, 4]]);
  });

  it('changes different sizes step by step', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.setCaret(0, { offset: 5 });
    changeSize(editor, () => 16);
    editor.setCaret(0, { offset: 0 });
    changeSize(editor, (size) => size + 1);
    expect(editor.looks().map(({ size }) => size)).toEqual([17, 11]);
  });

  it('aligns lines', () => {
    editor.startTyping(block('b1'), { offset: 0 });
    editor.setAlign('center');
    expect(editor.shown(block('b1'))!.align).toBe('center');
    editor.setAlign('left');
    expect(changes().blocks).toEqual([]);
  });
});

describe('looks', () => {
  const lines = { underline: { offset: -1, thickness: 0.5, color: '#000000' } };

  it('keep the proportions of what belongs to the letters', () => {
    expect(withSize(look({ rise: 2, spacing: 1, ...lines }), 20)).toEqual({ size: 20, rise: 4, spacing: 2, underline: { offset: -2, thickness: 1, color: '#000000' }, strike: undefined });
  });

  it('colour a line together with the letters unless it has its own colour', () => {
    expect(withColor(look(lines), '#ff0000')).toMatchObject({ color: '#ff0000', underline: { color: '#ff0000' } });
    expect(withColor(look({ underline: { ...lines.underline, color: '#00ff00' } }), '#ff0000')).toMatchObject({ underline: { color: '#00ff00' } });
  });

  it('have lines below or through the letters', () => {
    const { underline } = withLine(look(), 'underline', true);
    expect(underline!.offset).toBeLessThan(0);
    const { strike } = withLine(look({ size: 20 }), 'strike', true);
    expect(strike!.offset).toBeGreaterThan(3);
    expect(withLine(look(lines), 'underline', false)).toEqual({ underline: undefined });
  });
});

describe('adding text', () => {
  it('begins where someone clicked and looks like the text of the page', () => {
    editor.placeText(0, 200, 300);
    expect(objects()).toEqual([]);
    editor.type('New', 3);
    expect(added()).toMatchObject({ type: 'text', page: 0, x: 200 });
    expect(added().styles[0]).toMatchObject({ font: 'arimo-regular', size: 10, color: '#000000' });
    expect(editor.state.tool).toBe('edit');
    editor.undo();
    expect(objects()).toEqual([]);
  });

  it('leaves nothing behind when nothing was typed', () => {
    editor.placeText(0, 200, 300);
    editor.select(undefined);
    expect(objects()).toEqual([]);
    expect(editor.state.canUndo).toBe(false);
    editor.placeText(0, 200, 300);
    editor.type('a', 1);
    editor.type('', 0);
    expect(objects()).toEqual([]);
    editor.type('b', 1);
    expect(plainText(added().chars)).toBe('b');
  });

  it('can have a width', () => {
    editor.placeText(0, 200, 300, 60);
    editor.type('one two three four', 18);
    expect(added().width).toBe(60);
    expect(editor.shown(editor.state.selected!)!.layout.lineCount).toBe(2);
  });
});

describe('objects', () => {
  const rect: EditorObject = { id: 'r', page: 0, type: 'rect', x: 10, y: 10, w: 50, h: 40, stroke: '#ff0000', strokeWidth: 2, fill: null, opacity: 1 };
  const item: Item = { kind: 'object', page: 0, id: 'r' };

  it('are moved in one step, however long that takes', () => {
    editor.add(rect);
    const drag = editor.drag(item);
    drag(5, 5);
    expect(editor.state.isDragging).toBe(true);
    clock = 9000;
    drag(20, 30);
    editor.drop();
    expect(editor.state.isDragging).toBe(false);
    expect(objects()[0]).toMatchObject({ x: 30, y: 40 });
    editor.undo();
    expect(objects()[0]).toMatchObject({ x: 10, y: 10 });
  });

  it('are resized by their handles', () => {
    editor.add(rect);
    const resize = editor.resize(item, 'se');
    resize(110, 90);
    editor.drop();
    expect(objects()[0]).toMatchObject({ x: 10, y: 10, w: 100, h: 80 });
  });

  it('can be copied, brought to the front and deleted', () => {
    editor.add(rect);
    editor.duplicate();
    expect(objects()).toHaveLength(2);
    expect(editor.state.selected!.id).toBe(objects()[1]!.id);
    editor.select(item);
    editor.toFront();
    expect(objects().at(-1)!.id).toBe('r');
    editor.remove();
    expect(objects()).toHaveLength(1);
    expect(editor.state.selected).toBeUndefined();
    editor.undo();
    expect(editor.state.selected).toEqual(item);
  });

  it('look like the last one of their kind', () => {
    editor.add(rect);
    editor.change({ stroke: '#00ff00' });
    expect(objects()[0]).toMatchObject({ stroke: '#00ff00' });
    expect(editor.state.defaults.shape.stroke).toBe('#00ff00');
  });
});

describe('texts and pictures of the document', () => {
  const image: Item = { kind: 'image', page: 0, id: 'i1' };

  it('move as seen on the page', () => {
    editor.select(block('b1'));
    editor.drag(block('b1'))(10, 20);
    editor.drop();
    editor.drag(image)(10, 20);
    editor.drop();
    expect(changes().blocks).toEqual([{ id: 'b1', dx: 10, dy: -20 }]);
    expect(changes().images).toEqual([{ id: 'i1', matrix: [200, 0, 0, 100, 60, 280] }]);
    editor.nudge(-10, -20);
    expect(changes().images).toEqual([]);
  });

  it('are deleted', () => {
    editor.select(block('b1'));
    editor.remove();
    editor.select(image);
    editor.remove();
    expect(changes()).toEqual({ blocks: [{ id: 'b1', deleted: true }], images: [{ id: 'i1', deleted: true }], notes: [], fields: {} });
  });

  it('get another width', () => {
    const resize = editor.resize(block('b1'), 'right');
    resize(130, 100);
    editor.drop();
    expect(editor.shown(block('b1'))!.layout.lineCount).toBe(2);
    expect(editor.shown(block('b1'))!.column).toEqual({ s0: 100, s1: 130 });
  });

  it('are replaced by another picture', () => {
    editor.select(image);
    editor.replacePicture('photo', { width: 100, height: 100 });
    expect(changes().images).toEqual([{ id: 'i1', replacement: { picture: 'photo', fit: [0.5, 0, 0, 1, 0.25, 0] } }]);
    editor.setOpacity(0.5);
    expect(changes().images[0]).toMatchObject({ opacity: 0.5 });
  });
});

describe('find and replace', () => {
  it('looks through the document as it is now', () => {
    editor.startTyping(block('b2'), { offset: 0 });
    editor.type('Hello line', 5);
    editor.placeText(1, 10, 10);
    editor.type('say hello', 9);
    const matches = editor.find('hello', {});
    expect(matches.map(({ item, from, to }) => [item.kind, item.page, from, to])).toEqual([['block', 0, 0, 5], ['block', 0, 0, 5], ['block', 1, 0, 5], ['object', 1, 4, 9]]);
  });

  it('replaces everything in one step and keeps the look', () => {
    const matches = editor.find('l', {});
    editor.replaceMatches(matches, 'LL');
    expect(textOf(block('b1'))).toBe('HeLLLLo worLLd');
    expect(textOf(block('b4', 1))).toBe('HeLLLLo again');
    // Text whose letters are unknown stays.
    expect(textOf(block('b3'))).toBe('fixed');
    editor.undo();
    expect(textOf(block('b1'))).toBe('Hello world');
    expect(editor.state.canUndo).toBe(false);
  });

  it('selects what it found', () => {
    const [match] = editor.find('world', {});
    editor.showMatch(match!);
    expect(editor.state.selected).toEqual(block('b1'));
    expect(caret()).toEqual([6, 11]);
  });
});

describe('everyone who shows the editor', () => {
  it('is told about changes', () => {
    let calls = 0;
    const stop = editor.subscribe(() => calls++);
    editor.select(block('b1'));
    editor.select(block('b1'));
    expect(calls).toBe(1);
    stop();
    editor.select(undefined);
    expect(calls).toBe(1);
  });
});

describe('undoing something', () => {
  it('shows where it was', () => {
    editor.select(block('b2'));
    editor.nudge(0, 10);
    editor.select(block('b4', 1));
    editor.undo();
    expect(editor.state.selected).toEqual(block('b2'));
    const { reveal } = editor.state;
    expect(reveal).toEqual({ page: 0, area: editor.bounds(block('b2')) });
    // Other changes of the state do not ask for it again.
    editor.select(block('b4', 1));
    expect(editor.state.reveal).toBe(reveal);
    editor.redo();
    expect(editor.state.reveal).not.toBe(reveal);
    expect(editor.state.reveal).toEqual({ page: 0, area: editor.bounds(block('b2')) });
  });

  it('leaves that to the caret while someone types', () => {
    editor.startTyping(block('b1'), { offset: 5 });
    editor.type('Hello, world', 6);
    editor.undo();
    expect(editor.state.typing).toBeDefined();
    expect(editor.state.reveal).toBeUndefined();
  });
});
