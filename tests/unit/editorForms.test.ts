/** Filling in forms in the editor: what an answer changes, where fields are on the page, and which letters can be drawn. */
import { beforeEach, describe, expect, it } from 'vitest';
import { changesOf, hasChanges } from '@/features/editor/edits';
import { Editor } from '@/features/editor/editor';
import { missingLetters, placeOf } from '@/features/editor/fields';
import type { PageModel } from '@/features/editor/shownText';
import type { FieldLook, FieldWidget, FormField } from '@/pdf/forms/model';
import type { Matrix } from '@/pdf/matrix';
import { FontBook } from '@/pdf/text/metrics';
import type { FontInfo } from '@/pdf/text/model';
import { openForEditing, inProcess } from '../helpers/openDocument';
import { makeForm, string } from '../helpers/forms';
import { renderPage } from '../helpers/pdfjs';

const font = (id: string, letters: string, extra: Partial<FontInfo> = {}): FontInfo => ({
  id, family: id, bold: false, italic: false, serif: false, mono: false, ascent: 0.8, descent: -0.2, widths: new Map([...letters].map((c) => [c, 0.5])), substitute: 'arimo-regular', isClose: false, ...extra,
});
const book = new FontBook();
book.add([font('form', 'abc山'), font('arimo-regular', 'abcdé', { family: 'Arimo', bundled: true })]);

const field = (name: string, extra: Partial<FormField> = {}): FormField => ({ name, label: name, kind: 'text', value: [], pages: [0], isReadOnly: false, isRequired: false, ...extra });
const page = (index: number): PageModel => ({ index, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page([]), text: { box: [0, 0, 600, 800], blocks: [], images: [], fields: [], fonts: [], newFonts: [], isScan: false } });
let editor: Editor;
let clock = 0;
beforeEach(() => {
  clock = 0;
  editor = new Editor({ pageCount: 3, page, book }, () => clock);
});
const fields = (index: number): unknown => changesOf(editor.state.edits.pages[index]).fields;

describe('an answer', () => {
  it('belongs to every page that shows the field', () => {
    const name = field('name', { value: ['Maria'], pages: [0, 2] });
    expect(editor.answer(name)).toEqual(['Maria']);
    editor.fill(name, ['Anna']);
    expect(editor.answer(name)).toEqual(['Anna']);
    expect([0, 1, 2].map(fields)).toEqual([{ name: ['Anna'] }, {}, { name: ['Anna'] }]);
    // The same as before is no change.
    editor.fill(name, ['Maria']);
    expect(hasChanges(editor.state.edits)).toBe(false);
    expect(editor.state.canUndo).toBe(false);
  });

  it('is taken back as a whole', () => {
    const [name, town, box] = [field('name'), field('town'), field('box', { kind: 'check' })];
    for (const text of ['A', 'An', 'Ann']) editor.fill(name, [text]);
    for (const text of ['O', 'Os']) editor.fill(town, [text]);
    editor.fill(box, ['Yes']);
    editor.fill(box, []);
    const answers = (): unknown[] => [name, town, box].map((one) => editor.answer(one)[0]);
    const seen = [answers()];
    while (editor.state.canUndo) {
      editor.undo();
      seen.push(answers());
    }
    // Every click on a box counts.
    expect(seen).toEqual([['Ann', 'Os', undefined], ['Ann', 'Os', 'Yes'], ['Ann', 'Os', undefined], ['Ann', undefined, undefined], [undefined, undefined, undefined]]);
    editor.redo();
    expect(editor.answer(name)).toEqual(['Ann']);
  });

  it('begins a new step after going somewhere else', () => {
    const name = field('name');
    editor.fill(name, ['A']);
    editor.select(undefined);
    editor.fill(name, ['An']);
    editor.undo();
    expect(editor.answer(name)).toEqual(['A']);
  });

  it('is kept apart from other changes of the page', () => {
    editor.fill(field('name'), ['Ann']);
    editor.add({ id: 'x', page: 0, type: 'whiteout', x: 0, y: 0, w: 10, h: 10, color: '#ffffff', opacity: 1 });
    editor.undo();
    expect(fields(0)).toEqual({ name: ['Ann'] });
  });
});

describe('a page with answers', () => {
  it('is shown as it will be saved', async () => {
    const doc = await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', Rect: [50, 700, 250, 722] })]]);
    const engines = inProcess();
    const bytes = await doc.save();
    const open = await openForEditing(bytes, engines);
    const model = await open.read(0);
    expect(model.text.fields.map(({ field: { name } }) => name)).toEqual(['name']);
    const { page: exact } = await open.exact(0, { fields: { name: ['Anna'] } });
    expect(engines.calls.at(-1)).toMatchObject({ method: 'editPreview', args: { page: 0, changes: { fields: { name: ['Anna'] } } } });
    const annotations = await exact.getAnnotations();
    expect(annotations).toHaveLength(1);
    // The page that did not change comes from the file itself.
    const calls = engines.calls.length;
    await open.exact(0, { fields: {} });
    expect(engines.calls).toHaveLength(calls);
    expect((await renderPage(bytes, 1, 1)).pixel(60, 80).slice(0, 3)).toEqual([255, 255, 255]);
  });
});

describe('the place of a field', () => {
  const widget = (box: FieldWidget['box'], turn: FieldWidget['turn'] = 0): FieldWidget => ({ field: field('a'), box, turn, look: { font: 'arimo-regular', size: 12, color: '#000000', align: 'left', border: 1 } });
  /** A page of 600 × 800 points that is turned clockwise. */
  const VIEWS: Record<number, Matrix> = { 0: [1, 0, 0, -1, 0, 800], 90: [0, 1, 1, 0, 0, 0], 180: [-1, 0, 0, 1, 600, 0], 270: [0, -1, -1, 0, 800, 600] };

  it('is counted from the top of the page', () => {
    expect(placeOf(widget([50, 700, 250, 722]), VIEWS[0]!)).toEqual({ x: 150, y: 89, width: 200, height: 22, angle: 0 });
  });

  it('turns with the page, and against it when the form says so', () => {
    expect(placeOf(widget([50, 700, 250, 722]), VIEWS[90]!)).toEqual({ x: 711, y: 150, width: 200, height: 22, angle: 90 });
    // Text that runs up the page is upright again on a page that is turned.
    expect(placeOf(widget([50, 600, 72, 720], 90), VIEWS[90]!)).toEqual({ x: 660, y: 61, width: 120, height: 22, angle: 0 });
    expect(placeOf(widget([50, 600, 72, 720], 90), VIEWS[0]!)).toEqual({ x: 61, y: 140, width: 120, height: 22, angle: 270 });
    expect(placeOf(widget([50, 700, 250, 722]), VIEWS[180]!)).toMatchObject({ angle: 180, width: 200 });
    expect(placeOf(widget([50, 700, 250, 722], 90), VIEWS[270]!)).toMatchObject({ angle: 180, width: 22, height: 200 });
  });
});

describe('letters that cannot be drawn', () => {
  const look = (own?: string): FieldLook => ({ font: 'arimo-regular', ...(own && { own }), size: 12, color: '#000000', align: 'left', border: 1 });

  it('are those that neither the font of the form nor the included ones have', () => {
    expect(missingLetters(book, look(), 'a é\n山山x')).toEqual(['山', 'x']);
    expect(missingLetters(book, look('form'), 'a é\n山x')).toEqual(['x']);
  });

  it('include all that run from right to left', () => {
    book.add([font('hebrew', 'אב')]);
    expect(missingLetters(book, look('hebrew'), 'aא')).toEqual(['א']);
  });
});
