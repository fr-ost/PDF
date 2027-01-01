/** Deleting and moving comments, markings, drawings and links, and giving links a new address. */
import { PDFName, PDFString } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { NoteChange, NoteInfo } from '@/pdf/notes/model';
import { string, script } from '../helpers/forms';
import { annotationsOf, entryOf, give, kindsOf, notesOn, openSession, pageWithNotes, pagesWithNotes, quadsOf, saved, withNotes } from '../helpers/notes';
import { plainText } from '../helpers/objectPdf';

const text = (value: string): PDFString => PDFString.of(value);
const RECT = [100, 600, 300, 640];
const BOX = { x: 100, y: 152, w: 200, h: 40 };
/** One change for the first note of a kind. */
const first = (kind: NoteInfo['kind'], change: Omit<NoteChange, 'id'>) => (notes: NoteInfo[]): NoteChange[] => [{ ...change, id: notes.find((note) => note.kind === kind)!.id }];

describe('a deleted note', () => {
  it('is gone, and everything else stays', async () => {
    const doc = await pageWithNotes(({ note, drawing }) => [note('Stamp', RECT, { AP: { N: drawing('BT /F1 9 Tf (SECRET STAMP) Tj ET', 200, 40) } }), note('Link', RECT, { A: { S: 'URI', URI: text('https://example.com') } }), note('Ink', RECT)]);
    const { shown, file } = await withNotes(doc, first('stamp', { deleted: true }));
    expect(kindsOf(shown)).toEqual(['Link', 'Ink']);
    expect(kindsOf(file)).toEqual(['Link', 'Ink']);
    const rest = await plainText(file.bytes);
    expect(rest).toContain('https://example.com');
    expect(rest).not.toContain('SECRET');
  });

  it('takes its window and all answers along', async () => {
    const doc = await pageWithNotes(({ note }) => {
      const root = note('Highlight', RECT, { Contents: text('first secret') });
      const window = note('Popup', [320, 600, 500, 700], { Parent: root });
      const answer = note('Text', RECT, { IRT: root, Contents: text('second secret'), F: 30 });
      return [root, window, answer, note('Text', RECT, { IRT: answer, Contents: text('third secret'), F: 30 }), note('Text', RECT, { Contents: text('another comment') })];
    });
    for (const annotation of annotationsOf(doc).slice(0, 1)) give(annotation, { Popup: doc.getPage(0).node.Annots()!.get(1) });
    const { shown, file } = await withNotes(doc, first('highlight', { deleted: true }));
    expect(kindsOf(shown)).toEqual(['Text']);
    expect(kindsOf(file)).toEqual(['Text']);
    const rest = await plainText(file.bytes);
    expect(rest).toContain('another comment');
    expect(rest).not.toContain('secret');
  });

  it('takes the markings along that are one with it', async () => {
    const doc = await pageWithNotes(({ note }) => {
      const caret = note('Caret', [300, 600, 310, 610]);
      return [note('StrikeOut', RECT, { IRT: caret, RT: 'Group' }), caret, note('Square', RECT)];
    });
    const { shown, file } = await withNotes(doc, first('insertion', { deleted: true }));
    expect([kindsOf(shown), kindsOf(file)]).toEqual([['Square'], ['Square']]);
  });

  it('can be one that is written into the list of the page', async () => {
    const doc = await pageWithNotes(({ note }) => [{ Type: 'Annot', Subtype: 'Stamp', Rect: RECT, Contents: text('secret') }, note('Ink', RECT), { Type: 'Annot', Subtype: 'Square', Rect: RECT }]);
    const { shown, file } = await withNotes(doc, (notes) => [{ id: notes[2]!.id, deleted: true }, { id: notes[0]!.id, deleted: true }]);
    expect([kindsOf(shown), kindsOf(file)]).toEqual([['Ink'], ['Ink']]);
    expect(await plainText(file.bytes)).not.toContain('secret');
  });

  it('leaves the contents of the document that are meant for screen readers', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Link', RECT, { StructParent: 0 }), note('Ink', RECT)]);
    const { context, catalog } = doc;
    const [link, ink] = doc.getPage(0).node.Annots()!.asArray();
    const pg = doc.getPage(0).ref;
    const element = (ref: unknown, title: string) => context.register(context.obj({ Type: 'StructElem', S: 'Link', T: text(title), K: [{ Type: 'OBJR', Obj: ref, Pg: pg }] } as never));
    give(catalog, { StructTreeRoot: { Type: 'StructTreeRoot', K: [element(link, 'about the link'), element(ink, 'about the drawing')] } });
    const { file } = await withNotes(doc, first('link', { deleted: true }));
    const rest = await plainText(file.bytes);
    expect(rest).toContain('about the drawing');
    expect(rest).not.toContain('about the link');
  });

  it('is only gone from the picture of the page while nothing is saved', async () => {
    const session = await openSession(await pageWithNotes(({ note }) => [note('Stamp', RECT), { Type: 'Annot', Subtype: 'Ink', Rect: RECT }]));
    const before = await session.page(0);
    const objects = session.objectCount;
    await session.preview(0, { notes: [{ id: before.notes[0]!.id, deleted: true }, { id: before.notes[1]!.id, area: { x: 0, y: 0, w: 9, h: 9 } }] });
    expect((await session.page(0)).notes).toEqual(before.notes);
    expect(session.objectCount).toBe(objects);
  });

  it('can be unknown', async () => {
    const { shown, file } = await withNotes(await pageWithNotes(({ note }) => [note('Stamp', RECT)]), () => [{ id: '99 0', deleted: true }, { id: '#5', area: BOX }, { id: '', url: 'x' }]);
    expect([kindsOf(shown), kindsOf(file)]).toEqual([['Stamp'], ['Stamp']]);
  });
});

describe('a note in another place', () => {
  it('takes all its lines and corners along', async () => {
    const doc = await pageWithNotes(({ note }) => [
      note('Ink', RECT, { InkList: [[100, 600, 200, 640], [300, 600, 300, 640]] }), note('Line', RECT, { L: [100, 600, 300, 640] }), note('Polygon', RECT, { Vertices: [100, 600, 200, 640, 300, 600] }),
      note('FreeText', RECT, { CL: [100, 600, 150, 620, 300, 640] }), note('Redact', RECT, { QuadPoints: quadsOf([100, 600, 300, 640]) }), note('Ink', RECT, { Path: [[100, 600], [150, 600, 200, 620, 300, 640]] }),
    ]);
    const { shown, file } = await withNotes(doc, (notes) => notes.map(({ id }) => ({ id, area: { ...BOX, x: 110, y: 157 } })));
    for (const result of [shown, file]) {
      const list = annotationsOf(result);
      for (const annotation of list) expect(entryOf(annotation, 'Rect')).toBe('[ 110 595 310 635 ]');
      expect(entryOf(list[0]!, 'InkList')).toBe('[ [ 110 595 210 635 ] [ 310 595 310 635 ] ]');
      expect(entryOf(list[1]!, 'L')).toBe('[ 110 595 310 635 ]');
      expect(entryOf(list[2]!, 'Vertices')).toBe('[ 110 595 210 635 310 595 ]');
      expect(entryOf(list[3]!, 'CL')).toBe('[ 110 595 160 615 310 635 ]');
      expect(entryOf(list[4]!, 'QuadPoints')).toBe('[ 110 635 310 635 110 595 310 595 ]');
      expect(entryOf(list[5]!, 'Path')).toBe('[ [ 110 595 ] [ 160 595 210 615 310 635 ] ]');
    }
    // Opened again, it is where it was put.
    expect((await notesOn(file)).every(({ box }) => box.x === 110 && box.y === 157 && box.w === 200)).toBe(true);
  });

  it('can have another size', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Ink', RECT, { InkList: [[100, 600, 200, 640, 300, 600]] }), note('Square', RECT, { RD: [2, 4, 6, 8] })]);
    const { file } = await withNotes(doc, (notes) => notes.map(({ id }) => ({ id, area: { x: 100, y: 152, w: 100, h: 80 } })));
    const [ink, square] = annotationsOf(file);
    expect(entryOf(ink!, 'Rect')).toBe('[ 100 560 200 640 ]');
    expect(entryOf(ink!, 'InkList')).toBe('[ [ 100 560 150 640 200 560 ] ]');
    expect(entryOf(square!, 'RD')).toBe('[ 1 8 3 16 ]');
  });

  it('is where it is put on a page that is turned and cropped', async () => {
    const doc = await pageWithNotes(({ note, drawing }) => [note('Ink', RECT, { InkList: [[100, 600, 300, 640]] }), note('Text', [200, 600, 220, 640], { F: 4 | 8 | 16, AP: { N: drawing('0 0 20 40 re f', 20, 40) } })], { rotate: 90, extra: { CropBox: [50, 92, 450, 692] } });
    const before = await notesOn(doc);
    const areas = [{ x: 20, y: 30, w: 60, h: 100 }, { x: 15, y: 25, w: 20, h: 40 }];
    const { file } = await withNotes(doc, (notes) => notes.map(({ id }, i) => ({ id, area: areas[i]! })));
    const after = await notesOn(file);
    expect(after.map(({ box }) => box)).toEqual(areas);
    expect(after[0]!.shape.lines![0]).toEqual([20, 30, 80, 130]);
    expect(before[0]!.shape.lines![0]).toEqual([508, 50, 548, 250]);
  });

  it('keeps its size if that is not its own to choose', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Text', [100, 600, 120, 620]), note('Stamp', RECT, { F: 4 | 8 }), note('Highlight', RECT, { QuadPoints: quadsOf([100, 600, 300, 640]) })]);
    const { file } = await withNotes(doc, (notes) => notes.map(({ id }) => ({ id, area: { x: 10, y: 20, w: 400, h: 400 } })));
    expect(annotationsOf(file).map((annotation) => entryOf(annotation, 'Rect'))).toEqual(['[ 10 752 30 772 ]', '[ 10 732 210 772 ]', '[ 100 600 300 640 ]']);
  });

  it('takes its window, its answers and what is one with it along', async () => {
    const doc = await pageWithNotes(({ note }) => {
      const root = note('Square', RECT);
      return [note('Ink', [90, 590, 100, 600], { IRT: root, RT: 'Group' }), root, note('Popup', [320, 600, 500, 700], { Parent: root }), note('Text', RECT, { IRT: root, Contents: text('Yes'), F: 30 })];
    });
    const [{ box }] = await notesOn(doc) as [NoteInfo];
    expect(box).toEqual({ x: 90, y: 152, w: 210, h: 50 });
    const { file } = await withNotes(doc, ([note]) => [{ id: note!.id, area: { ...note!.box, x: 100, y: 142 } }]);
    expect(annotationsOf(file).map((annotation) => entryOf(annotation, 'Rect'))).toEqual(['[ 100 600 110 610 ]', '[ 110 610 310 650 ]', '[ 330 610 510 710 ]', '[ 110 610 310 650 ]']);
  });

  it('can be changed again in the saved file', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Line', RECT, { L: [100, 600, 300, 640] })]);
    const once = (await withNotes(doc, ([note]) => [{ id: note!.id, area: { ...BOX, x: 50 } }])).file;
    const twice = (await withNotes(once, ([note]) => [{ id: note!.id, area: BOX }])).file;
    expect(entryOf(annotationsOf(twice)[0]!, 'L')).toBe('[ 100 600 300 640 ]');
  });
});

describe('the address of a link', () => {
  it('can be changed', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Link', RECT, { A: { S: 'URI', URI: text('https://old.example') }, PA: { S: 'URI', URI: text('https://old.example') } })]);
    const { shown, file } = await withNotes(doc, first('link', { url: 'example.com/a(b)' }));
    for (const result of [shown, file]) expect((await notesOn(result))[0]).toMatchObject({ url: 'https://example.com/a(b)' });
    expect(await plainText(file.bytes)).not.toContain('old.example');
  });

  it('takes the place of a page', async () => {
    const doc = await pagesWithNotes(({ note }) => [[note('Link', RECT), note('Link', RECT)], []]);
    const [named, direct] = annotationsOf(doc);
    give(named!, { Dest: [doc.getPage(1).ref, 'Fit'] });
    give(direct!, { A: { S: 'GoTo', D: [doc.getPage(1).ref, 'Fit'] } });
    const { file } = await withNotes(doc, (notes) => notes.map(({ id }) => ({ id, url: 'mailto:me@example.com' })));
    for (const link of await notesOn(file)) {
      expect(link.url).toBe('mailto:me@example.com');
      expect(link.page).toBeUndefined();
    }
  });

  it('stays as it is if the new one cannot be opened', async () => {
    const doc = await pageWithNotes(({ note }) => [note('Link', RECT, { A: { S: 'URI', URI: text('https://example.com') } }), note('Stamp', RECT)]);
    for (const url of ['', 'javascript:alert(1)', 'file:///etc/passwd']) expect((await notesOn((await withNotes(doc, first('link', { url }))).file))[0]!.url).toBe('https://example.com');
    // Only links open something.
    expect(annotationsOf((await withNotes(doc, first('stamp', { url: 'example.com' }))).file)[1]!.has(PDFName.of('A'))).toBe(false);
  });
});

describe('notes together with other changes', () => {
  it('leave fields without a name where they are', async () => {
    // Such fields are known by their place in the list, which a deleted note changes.
    const doc = await pageWithNotes(({ note }) => [note('Stamp', RECT), note('Widget', [100, 500, 300, 520], { FT: 'Tx' })]);
    const session = await openSession(doc);
    const page = await session.page(0);
    const field = page.fields[0]!.field.name;
    const file = await saved(doc, { 0: { notes: [{ id: page.notes[0]!.id, deleted: true }], fields: { [field]: ['An answer'] } } });
    expect(kindsOf(file)).toEqual(['Widget']);
    expect((await (await openSession(file)).page(0)).fields[0]!.field.value).toEqual(['An answer']);
  });

  it('are changed on all pages', async () => {
    const doc = await pagesWithNotes(({ note }) => [[note('Stamp', RECT, { Contents: text('secret') })], [], [note('Ink', RECT, { Contents: text('secret') }), note('Link', RECT, { A: script('app.alert(1)'), T: string('x') })]]);
    const ids = await Promise.all([0, 2].map(async (page) => (await notesOn(doc, page))[0]!.id));
    const file = await saved(doc, { 0: { notes: [{ id: ids[0]!, deleted: true }] }, 2: { notes: [{ id: ids[1]!, deleted: true }] } });
    expect([0, 1, 2].map((page) => kindsOf(file, page))).toEqual([[], [], ['Link']]);
    expect(await plainText(file.bytes)).not.toContain('secret');
  });
});
