/** Filling in forms in the editor: what an answer changes, where fields are on the page, and which letters can be drawn. */
import { beforeEach, describe, expect, it } from 'vitest';
import { changesOf, hasChanges } from '@/features/editor/edits';
import { Editor } from '@/features/editor/editor';
import { answerFont, answerOf, descriptionOf, isInPicture, missingLetters, placeOf, radioGroups, textIn, unmetExpectation } from '@/features/editor/fields';
import type { PageModel } from '@/features/editor/shownText';
import type { Calculation, FieldLook, FieldWidget, FormField, NumberFormat } from '@/pdf/forms/model';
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
const widget = (of: FormField, extra: Partial<FieldWidget> = {}): FieldWidget => ({ field: of, box: [50, 700, 250, 722], turn: 0, look: { font: 'arimo-regular', size: 12, color: '#000000', align: 'left', border: 1 }, ...extra });
/** The fields of every page. */
let widgets: FieldWidget[][] = [];
const page = (index: number): PageModel => ({ index, width: 600, height: 800, toView: [1, 0, 0, -1, 0, 800], fonts: book.page([]), text: { box: [0, 0, 600, 800], blocks: [], images: [], fields: widgets[index] ?? [], fonts: [], newFonts: [], notes: [], isScan: false } });
let editor: Editor;
let clock = 0;
beforeEach(() => {
  clock = 0;
  widgets = [];
  editor = new Editor({ pageCount: 3, page, book, form: { calculations: [], signatures: [] } }, () => clock);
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

describe('totals', () => {
  const [count, price, note] = [field('count'), field('price', { pages: [2] }), field('note')];
  const total = field('total', { pages: [1], isCalculated: true, isReadOnly: true });
  const double = field('double', { pages: [0], isCalculated: true, isReadOnly: true });
  const calculations: Calculation[] = [
    { field: total, formula: { call: 'product', of: [{ field: 'count' }, { field: 'price' }] }, inputs: [count, price] },
    { field: double, formula: { call: '*', of: [2, { field: 'total' }] }, inputs: [total] },
  ];
  beforeEach(() => {
    widgets = [[widget(double), widget(count), widget(note)], [widget(total)], [widget(price)]];
    editor = new Editor({ pageCount: 3, page, book, form: { calculations, signatures: [] } }, () => clock);
  });

  it('follow the answers on all pages', () => {
    editor.fill(count, ['2']);
    editor.fill(price, ['3.5']);
    expect([total, double].map((one) => editor.answer(one))).toEqual([['7'], ['14']]);
    expect([0, 1, 2].map(fields)).toEqual([{ count: ['2'], double: ['14'] }, { total: ['7'] }, { price: ['3.5'] }]);
    editor.fill(note, ['2']);
    expect(editor.answer(total)).toEqual(['7']);
  });

  it('go back together with the answer', () => {
    editor.enterField({ page: 0, index: 1 });
    for (const text of ['1', '12']) editor.fill(count, [text]);
    editor.enterField({ page: 2, index: 0 });
    editor.fill(price, ['2']);
    expect(editor.answer(double)).toEqual(['48']);
    editor.undo();
    expect(editor.answer(total)).toEqual(['0']);
    editor.leaveField({ page: 2, index: 0 });
    editor.undo();
    expect(hasChanges(editor.state.edits)).toBe(false);
    // What someone has typed comes into sight, not what follows from it.
    expect(editor.state.field).toEqual({ page: 0, index: 1, isRevealed: true });
  });
});

describe('the field that is being filled in', () => {
  const [name, town] = [field('name', { pages: [0, 2] }), field('town', { pages: [1] })];
  beforeEach(() => {
    widgets = [[widget(town), widget(name)], [widget(town)], [widget(name)]];
  });

  it('is the only thing that is chosen', () => {
    editor.add({ id: 'x', page: 0, type: 'whiteout', x: 0, y: 0, w: 10, h: 10, color: '#ffffff', opacity: 1 });
    expect(editor.state.selected?.id).toBe('x');
    editor.enterField({ page: 0, index: 1 });
    expect([editor.state.selected, editor.state.field]).toEqual([undefined, { page: 0, index: 1 }]);
    editor.fill(name, ['Ann']);
    expect(editor.state.field).toEqual({ page: 0, index: 1 });
    editor.select({ page: 0, kind: 'object', id: 'x' });
    expect(editor.state.field).toBeUndefined();
    editor.enterField({ page: 0, index: 1 });
    editor.setTool('draw');
    expect(editor.state.field).toBeUndefined();
  });

  it('is left without touching what came after it', () => {
    editor.enterField({ page: 0, index: 0 });
    editor.enterField({ page: 0, index: 1 });
    // The first field says that it lost the keyboard when the second one already has it.
    editor.leaveField({ page: 0, index: 0 });
    expect(editor.state.field).toEqual({ page: 0, index: 1 });
    editor.leaveField({ page: 0, index: 1 });
    expect(editor.state.field).toBeUndefined();
  });

  it('is the one that an undone change belongs to', () => {
    editor.enterField({ page: 0, index: 1 });
    editor.fill(name, ['Ann']);
    editor.enterField({ page: 1, index: 0 });
    editor.fill(town, ['Oslo']);
    editor.undo();
    expect(editor.state.field).toEqual({ page: 1, index: 0, isRevealed: true });
    editor.undo();
    expect(editor.state.field).toEqual({ page: 0, index: 1, isRevealed: true });
    editor.leaveField({ page: 0, index: 1 });
    expect(editor.state.field).toBeUndefined();
    editor.enterField({ page: 2, index: 0 });
    editor.redo();
    // It is the same field where someone already is.
    expect(editor.state.field).toEqual({ page: 2, index: 0, isRevealed: true });
    editor.add({ id: 'x', page: 0, type: 'whiteout', x: 0, y: 0, w: 10, h: 10, color: '#ffffff', opacity: 1 });
    editor.enterField({ page: 0, index: 0 });
    editor.undo();
    expect(editor.state.field).toBeUndefined();
  });
});

describe('what the page itself shows', () => {
  const name = field('name', { value: ['Maria'] });
  const shown = { fields: { name: ['Anna'] }, isChanged: true };

  it('is an answer once it has been drawn', () => {
    expect(isInPicture(widget(name), ['Maria'], { fields: {}, isChanged: false })).toBe(true);
    expect(isInPicture(widget(name), ['Anna'], { fields: {}, isChanged: false })).toBe(false);
    expect(isInPicture(widget(name), ['Anna'], shown)).toBe(true);
    expect(isInPicture(widget(name), ['Maria'], shown)).toBe(false);
    // Nothing is there yet.
    expect(isInPicture(widget(name), ['Maria'], undefined)).toBe(false);
  });

  it('is not what the form leaves to other apps, until the page has changed', () => {
    const undrawn = widget(name, { isUndrawn: true });
    expect(isInPicture(undrawn, ['Maria'], { fields: {}, isChanged: false })).toBe(false);
    expect(isInPicture(undrawn, ['Maria'], { fields: { town: ['Oslo'] }, isChanged: true })).toBe(true);
  });
});

describe('a control for a field', () => {
  const country = field('country', { kind: 'choice', isEditable: true, options: [{ value: 'NO', label: 'Norway' }, { value: 'FI', label: 'Finland' }] });

  it('has the text of the answer, and turns text into one', () => {
    const name = field('name');
    expect(textIn(name, [])).toBe('');
    expect(textIn(name, ['Ann'])).toBe('Ann');
    expect(answerOf(name, 'Ann')).toEqual(['Ann']);
    // An empty field has no answer, so it is the same as before someone wrote in it.
    expect(answerOf(name, '')).toEqual([]);
  });

  it('shows the names of options, and stores what the form knows them by', () => {
    expect(textIn(country, ['FI'])).toBe('Finland');
    expect(answerOf(country, 'Finland')).toEqual(['FI']);
    expect(answerOf(country, 'Bangladesh')).toEqual(['Bangladesh']);
    expect(textIn(country, ['Bangladesh'])).toBe('Bangladesh');
  });

  it('takes numbers the way the form writes them', () => {
    const format: NumberFormat = { kind: 'number', decimals: 2, group: '.', point: ',', currency: ' €', isCurrencyFirst: false };
    const [euros, dollars] = [field('euros', { format }), field('dollars', { format: { ...format, group: ',', point: '.', currency: '$' } })];
    expect(['1.234,5', '1234,5 €', '12,', '-', 'soon'].map((text) => answerOf(euros, text)[0])).toEqual(['1234.5', '1234.5', '12', '-', 'soon']);
    expect(['1,234.5', '$5', '3,14'].map((text) => answerOf(dollars, text)[0])).toEqual(['1234.5', '5', '3.14']);
    expect([textIn(euros, ['1234.5']), textIn(euros, ['soon']), textIn(dollars, ['1234.5']), textIn(euros, [])]).toEqual(['1234,5', 'soon', '1234.5', '']);
    // Dates stay as they were typed.
    const day = field('day', { format: { kind: 'date', pattern: 'mm/dd/yyyy' } });
    expect([answerOf(day, '1/5/24'), textIn(day, ['1/5/24'])]).toEqual([['1/5/24'], '1/5/24']);
    expect([unmetExpectation(euros, ['5']), unmetExpectation(euros, []), unmetExpectation(field('a'), ['x'])]).toEqual([undefined, undefined, undefined]);
    expect(unmetExpectation(euros, ['soon'])).toBe('a number');
    expect(unmetExpectation(day, ['soon'])).toMatch(/^a date like \d\d\/\d\d\/\d{4}$/);
  });

  it('is described only by words that are meant for people', () => {
    expect(descriptionOf(field('form.f1_01', { label: 'f1_01' }))).toBeUndefined();
    expect(descriptionOf(field('form.f1_01', { label: 'Date of birth' }))).toBe('Date of birth');
  });

  it('makes text as large as the page does', () => {
    const { width } = answerFont(book, { font: 'arimo-regular', own: 'form', size: 12, color: '#000000', align: 'left', border: 1 });
    expect(width('abc')).toBe(1.5);
    expect(width('山é')).toBe(1);
  });

  it('lets one button of a group be chosen, or all that stand for the same answer', () => {
    const size = field('size', { kind: 'radio' });
    const names = radioGroups(['S', 'M', 'S'].map((state) => widget(size, { state })), 0);
    expect(names[0]).toBe(names[1]);
    expect(names[2]).not.toBe(names[0]);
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
  const at = (box: FieldWidget['box'], turn: FieldWidget['turn'] = 0): FieldWidget => widget(field('a'), { box, turn });
  /** A page of 600 × 800 points that is turned clockwise. */
  const VIEWS: Record<number, Matrix> = { 0: [1, 0, 0, -1, 0, 800], 90: [0, 1, 1, 0, 0, 0], 180: [-1, 0, 0, 1, 600, 0], 270: [0, -1, -1, 0, 800, 600] };

  it('is counted from the top of the page', () => {
    expect(placeOf(at([50, 700, 250, 722]), VIEWS[0]!)).toEqual({ x: 150, y: 89, width: 200, height: 22, angle: 0 });
  });

  it('turns with the page, and against it when the form says so', () => {
    expect(placeOf(at([50, 700, 250, 722]), VIEWS[90]!)).toEqual({ x: 711, y: 150, width: 200, height: 22, angle: 90 });
    // Text that runs up the page is upright again on a page that is turned.
    expect(placeOf(at([50, 600, 72, 720], 90), VIEWS[90]!)).toEqual({ x: 660, y: 61, width: 120, height: 22, angle: 0 });
    expect(placeOf(at([50, 600, 72, 720], 90), VIEWS[0]!)).toEqual({ x: 61, y: 140, width: 120, height: 22, angle: 270 });
    expect(placeOf(at([50, 700, 250, 722]), VIEWS[180]!)).toMatchObject({ angle: 180, width: 200 });
    expect(placeOf(at([50, 700, 250, 722], 90), VIEWS[270]!)).toMatchObject({ angle: 180, width: 22, height: 200 });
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
