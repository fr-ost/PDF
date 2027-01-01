/** Notes, markings and links that other apps have put above a page, as things that the editor can change. */
import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type Item } from '@/features/editor/editor';
import { changesOf } from '@/features/editor/edits';
import type { PageModel } from '@/features/editor/shownText';
import type { NoteInfo } from '@/pdf/notes/model';
import { FontBook } from '@/pdf/text/metrics';
import type { BlockInfo, ImageInfo } from '@/pdf/text/model';

const book = new FontBook();
book.add(['F1', 'arimo-regular'].map((id) => ({
  id, family: id, bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map([...'abcdefghijklmnopqrstuvwxyz '].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: false, bundled: id !== 'F1',
})));
/** Letters that are 5 wide and start at 100, on a line from 92 to 102 if `t` is 700. */
const line = (id: string, text: string, t: number, editable = true): BlockInfo => ({
  id, cos: 1, sin: 0, align: 'left', left: 100, right: 100 + text.length * 5, open: true, leading: 12, space: 0.5, editable,
  styles: [{ font: 'F1', size: 10, color: '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0 }],
  chars: [...text].map((c, i) => ({ text: c, s: 100 + i * 5, width: 5, style: 0 })), lines: [{ t, s0: 100, s1: 100 + text.length * 5, from: 0, to: text.length, end: 'break' }],
});
const picture: ImageInfo = { id: 'i1', matrix: [200, 0, 0, 100, 50, 300], box: [50, 300, 250, 400], width: 400, height: 200, opacity: 1 };

const areaNote = (id: string, kind: NoteInfo['kind'], [x, y, w, h]: [number, number, number, number], more: Partial<NoteInfo> = {}): NoteInfo => ({ id, kind, box: { x, y, w, h }, shape: { areas: [{ x, y, w, h }] }, grip: 'resize', ...more });
const notes: NoteInfo[] = [
  areaNote('link', 'link', [130, 91, 25, 12], { url: 'https://example.com' }),
  areaNote('marker', 'highlight', [100, 92, 50, 10], { grip: 'none' }),
  areaNote('stamp', 'stamp', [400, 500, 100, 50]),
  { id: 'pen', kind: 'drawing', box: { x: 300, y: 600, w: 100, h: 50 }, shape: { lines: [[300, 600, 400, 650]] }, grip: 'resize' },
  areaNote('frame', 'rectangle', [300, 700, 100, 50]),
  areaNote('logo', 'link', [60, 410, 20, 20], { page: 3 }),
  areaNote('comment', 'comment', [20, 20, 20, 20], { grip: 'move', isIcon: true, author: 'Anna', text: 'Right?' }),
];
const page: PageModel = {
  index: 0, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page(['F1']),
  text: { box: [0, 0, 600, 800], blocks: [line('b1', 'hello world', 700), line('b2', 'fixed', 600, false)], images: [picture], fonts: ['F1'], newFonts: [], fields: [], notes, isScan: false },
};
const note = (id: string): Item => ({ kind: 'note', page: 0, id });
const block: Item = { kind: 'block', page: 0, id: 'b1' };
let editor: Editor;
let clock = 0;
beforeEach(() => {
  clock = 0;
  editor = new Editor({ pageCount: 1, page: () => page, book, form: { calculations: [], signatures: [] } }, () => clock);
});
const changes = (): ReturnType<typeof changesOf>['notes'] => changesOf(editor.state.edits.pages[0]).notes;
/** What the engine says once it has made the page with all changes so far. */
const settle = (shown: NoteInfo[]): void => editor.showNotes(0, editor.state.edits.pages[0], shown);

describe('notes, markings and links of a document', () => {
  it('are on the way through the page', () => {
    const seen: string[] = [];
    while (editor.selectNext(0, 1)) seen.push(editor.state.selected!.id);
    expect(seen).toEqual(['comment', 'link', 'b1', 'marker', 'b2', 'i1', 'logo', 'stamp', 'pen', 'frame']);
  });

  it('can be deleted, and come back', () => {
    editor.select(note('stamp'));
    editor.remove();
    expect(changes()).toEqual([{ id: 'stamp', deleted: true }]);
    expect(editor.state.selected).toBeUndefined();
    expect([editor.note(note('stamp')), editor.bounds(note('stamp'))]).toEqual([undefined, undefined]);
    expect(editor.items(0).map(({ id }) => id)).not.toContain('stamp');
    settle(notes.filter(({ id }) => id !== 'stamp'));
    editor.undo();
    expect(changes()).toEqual([]);
    expect(editor.state.selected).toEqual(note('stamp'));
    expect(editor.state.reveal).toEqual({ page: 0, area: notes[2]!.box });
    editor.redo();
    expect(editor.note(note('stamp'))).toBeUndefined();
  });

  it('move with the pointer and with the keyboard, if they have a place of their own', () => {
    const drag = editor.drag(note('pen'));
    drag(5, 5);
    drag(10, 20);
    editor.drop();
    expect(changes()).toEqual([{ id: 'pen', area: { x: 310, y: 620, w: 100, h: 50 } }]);
    expect(editor.note(note('pen'))).toMatchObject({ box: { x: 310, y: 620, w: 100, h: 50 }, shape: { lines: [[310, 620, 410, 670]] } });
    editor.nudge(-1, 0);
    expect(editor.bounds(note('pen'))!.x).toBe(309);
    editor.undo();
    editor.undo();
    expect(editor.state.canUndo).toBe(false);
    // A marking belongs to its words.
    editor.drag(note('marker'))(10, 20);
    editor.drop();
    expect([changes(), editor.state.canUndo]).toEqual([[], false]);
  });

  it('stay within reach', () => {
    editor.drag(note('comment'))(-500, 0);
    expect(editor.bounds(note('comment'))!.x).toBe(-10);
  });

  it('become larger and smaller, and keep their proportions if they are pictures', () => {
    const sizeAfter = (id: string, x: number, y: number): [number, number] => {
      editor.resize(note(id), 'se')(x, y);
      editor.drop();
      const { w, h } = editor.bounds(note(id))!;
      return [w, h];
    };
    expect(sizeAfter('frame', 350, 790)).toEqual([50, 90]);
    expect(sizeAfter('link', 190, 101)).toEqual([60, 10]);
    expect(sizeAfter('stamp', 600, 700)).toEqual([200, 100]);
    expect(sizeAfter('pen', 500, 700)).toEqual([200, 100]);
    expect(editor.note(note('pen'))!.shape.lines).toEqual([[300, 600, 500, 700]]);
    // This one always has the size that the viewer gives it.
    expect(sizeAfter('comment', 200, 200)).toEqual([20, 20]);
  });

  it('are where their text has taken them', () => {
    editor.drag(block)(0, 40);
    editor.drop();
    settle([{ ...notes[0]!, box: { ...notes[0]!.box, y: 131 }, shape: { areas: [{ ...notes[0]!.box, y: 131 }] } }, ...notes.slice(1)]);
    expect(editor.bounds(note('link'))!.y).toBe(131);
    // From there, it can be moved on.
    editor.drag(note('link'))(0, 10);
    editor.drop();
    expect(changes()).toEqual([{ id: 'link', area: { x: 130, y: 141, w: 25, h: 12 } }]);
    settle([{ ...notes[0]!, box: { ...notes[0]!.box, y: 141 } }, ...notes.slice(1)]);
    editor.undo();
    expect(editor.bounds(note('link'))!.y).toBeLessThan(141);
  });

  it('can be gone with their text, and be there again with it', () => {
    editor.startTyping(block, { offset: 0 });
    editor.type('', 0);
    settle(notes.filter(({ id }) => id !== 'link' && id !== 'marker'));
    expect(editor.items(0).map(({ id }) => id)).toEqual(expect.not.arrayContaining(['link', 'marker']));
    editor.undo();
    // Before the page has been made again.
    expect(editor.items(0).map(({ id }) => id)).toEqual(expect.arrayContaining(['link', 'marker']));
  });

  it('cannot be moved once they are on several lines', () => {
    const areas = [{ x: 130, y: 91, w: 25, h: 12 }, { x: 100, y: 103, w: 25, h: 12 }];
    settle([{ ...notes[0]!, box: { x: 100, y: 91, w: 55, h: 24 }, shape: { areas }, grip: 'none' }, ...notes.slice(1)]);
    editor.drag(note('link'))(0, 10);
    expect(changes()).toEqual([]);
  });

  it('can open another address', () => {
    editor.select(note('link'));
    editor.change({ url: 'https://example.co' });
    editor.change({ url: 'https://example.org' });
    expect(changes()).toEqual([{ id: 'link', url: 'https://example.org' }]);
    expect(editor.note(note('link'))!.url).toBe('https://example.org');
    editor.change({ url: 'https://example.com' });
    expect([changes(), editor.state.canUndo]).toEqual([[], false]);
    // Only links open something.
    editor.select(note('stamp'));
    editor.change({ url: 'https://example.org' });
    expect(changes()).toEqual([]);
  });

  it('are found by the words and pictures that they belong to', () => {
    const at = (offset: number): string[] => {
      editor.startTyping(block, { offset });
      return editor.notesHere().map(({ id }) => id);
    };
    // "hello worl" is marked, and "world" is linked.
    expect([at(0), at(3), at(7), at(10), at(11)]).toEqual([['marker'], ['marker'], ['link', 'marker'], ['link', 'marker'], ['link']]);
    editor.escape();
    expect(editor.notesHere().map(({ id }) => id)).toEqual(['link', 'marker']);
    editor.select({ kind: 'image', page: 0, id: 'i1' });
    expect(editor.notesHere()).toEqual([note('logo')]);
    for (const other of [undefined, note('link'), note('stamp')]) {
      editor.select(other);
      expect(editor.notesHere()).toEqual([]);
    }
  });

  it('answer at once, however many there are', () => {
    const many = Array.from({ length: 30_000 }, (_, i) => areaNote(`n${i}`, 'rectangle', [i % 600, i % 800, 10, 10]));
    const full: PageModel = { ...page, text: { ...page.text, notes: many } };
    editor = new Editor({ pageCount: 1, page: () => full, book, form: { calculations: [], signatures: [] } }, () => clock);
    editor.showNotes(0, undefined, many);
    const start = performance.now();
    expect(editor.items(0)).toHaveLength(many.length + 3);
    expect(performance.now() - start).toBeLessThan(600);
  });
});

describe('text boxes of other apps', () => {
  const box = areaNote('7 0', 'textBox', [95, 180, 120, 40], { block: '7 0/t0.0', author: 'Anna', text: 'reply soon', replies: [{ author: 'Ben', text: 'Done.' }] });
  const words: BlockInfo = { ...line('7 0/t0.0', 'reply soon', 600), box: [95, 580, 215, 620] };
  const boxed: PageModel = { ...page, text: { ...page.text, blocks: [...page.text.blocks, words], notes: [...notes, box] } };
  const item: Item = { kind: 'block', page: 0, id: '7 0/t0.0' };
  beforeEach(() => {
    editor = new Editor({ pageCount: 1, page: () => boxed, book, form: { calculations: [], signatures: [] } }, () => clock);
  });
  const isThere = (): boolean => editor.items(0).some(({ id }) => id === item.id);
  const unchanged = { note: box, area: box.box };

  it('are one thing with their text, which can be typed into, found and replaced', () => {
    expect(editor.items(0).filter(({ id }) => id.startsWith('7 0'))).toEqual([item]);
    editor.startTyping(item, { offset: 6 });
    editor.type('reply very soon', 11);
    expect(changesOf(editor.state.edits.pages[0])).toMatchObject({ blocks: [{ id: item.id }], notes: [] });
    const found = editor.find('soon', { matchCase: false, wholeWords: false });
    expect(found.map((match) => match.item)).toEqual([item]);
    expect(editor.replaceMatches(found, 'today')).toBe(1);
    expect(editor.shown(item)!.text.chars.map(({ text }) => text).join('')).toBe('reply very today');
  });

  it('say who wrote them, what was answered, and where they are now', () => {
    expect(editor.boxOf(item)).toEqual(unchanged);
    for (const other of [block, note('stamp'), { ...item, kind: 'note' as const }]) expect(editor.boxOf(other)).toBeUndefined();
    editor.drag(item)(0, 50);
    editor.drop();
    expect(editor.boxOf(item)).toMatchObject({ note: { author: 'Anna' }, area: { x: 95, y: 230 } });
  });

  it('have nothing to do with what is marked below them', () => {
    const marked = { ...boxed, text: { ...boxed.text, notes: [...boxed.text.notes, areaNote('below', 'highlight', [90, 190, 200, 12], { grip: 'none' })] } };
    editor = new Editor({ pageCount: 1, page: () => marked, book, form: { calculations: [], signatures: [] } }, () => clock);
    editor.select(item);
    expect(editor.notesHere()).toEqual([]);
    editor.startTyping(item, { offset: 3 });
    expect(editor.notesHere()).toEqual([]);
  });

  it('can be deleted, and come back', () => {
    editor.select(item);
    editor.remove();
    expect([isThere(), editor.boxOf(item)]).toEqual([false, undefined]);
    settle(notes);
    editor.undo();
    expect([isThere(), editor.boxOf(item), editor.state.selected]).toEqual([true, unchanged, item]);
  });

  it('are gone without their letters', () => {
    editor.startTyping(item, { offset: 0 });
    editor.type('', 0);
    // Someone may go on typing in it.
    settle([...notes, box]);
    expect(editor.boxOf(item)).toEqual(unchanged);
    editor.escape();
    settle(notes);
    expect(editor.boxOf(item)).toBeUndefined();
    editor.undo();
    expect(editor.boxOf(item)).toEqual(unchanged);
  });
});
