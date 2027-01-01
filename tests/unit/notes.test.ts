/** Comments, markings, drawings, stamps and links that are already on a page: how the editor reads them. */
import { PDFDict, PDFString, degrees } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { NoteInfo, NoteKind } from '@/pdf/notes/model';
import { annotationsOf, give, notesOn, pageWithNotes, pagesWithNotes, quadsOf as quads, type NoteTools } from '../helpers/notes';

const text = (value: string): PDFString => PDFString.of(value);
const RECT = [100, 600, 300, 640];
/** The same on the displayed page. */
const BOX = { x: 100, y: 152, w: 200, h: 40 };
const only = async (make: (tools: NoteTools) => unknown[]): Promise<NoteInfo> => {
  const notes = await notesOn(await pageWithNotes(make));
  expect(notes).toHaveLength(1);
  return notes[0]!;
};

describe('what lies above a page', () => {
  it('is known by what people call it', async () => {
    const kinds: [string, NoteKind][] = [
      ['Text', 'comment'], ['Highlight', 'highlight'], ['Underline', 'underline'], ['Squiggly', 'squiggly'], ['StrikeOut', 'strike'], ['Caret', 'insertion'], ['FreeText', 'textBox'],
      ['Ink', 'drawing'], ['Line', 'line'], ['PolyLine', 'line'], ['Square', 'rectangle'], ['Circle', 'ellipse'], ['Polygon', 'polygon'], ['Stamp', 'stamp'], ['Redact', 'redaction'],
      ['FileAttachment', 'file'], ['Sound', 'media'], ['Movie', 'media'], ['Screen', 'media'], ['RichMedia', 'media'], ['3D', 'media'], ['Watermark', 'watermark'], ['Link', 'link'],
    ];
    const notes = await notesOn(await pageWithNotes(({ note }) => kinds.map(([kind]) => note(kind, RECT))));
    expect(notes.map(({ kind }) => kind)).toEqual(kinds.map(([, kind]) => kind));
    expect(new Set(notes.map(({ id }) => id)).size).toBe(kinds.length);
    expect(notes[1]!.box).toEqual(BOX);
  });

  it('is only what can be seen and is no field of a form', async () => {
    const doc = await pageWithNotes(({ note, context }) => [
      note('Widget', RECT, { FT: 'Tx', T: text('a') }), note('Popup', RECT), note('Stamp', RECT, { F: 2 }), note('Stamp', RECT, { F: 32 }), note('TrapNet', RECT), note('Highlight', [1, 2]),
      context.obj(7), context.obj(['a']), note('Link', [100, 600, 100, 600]), note('Stamp', [700, 600, 800, 640]), note('Stamp', RECT),
    ]);
    expect((await notesOn(doc)).map(({ kind }) => kind)).toEqual(['stamp']);
  });

  it('can be written into the list of the page itself, and be listed twice', async () => {
    const doc = await pageWithNotes(({ note }) => {
      const twice = note('Ink', RECT);
      return [{ Type: 'Annot', Subtype: 'Stamp', Rect: RECT }, twice, { Type: 'Annot', Subtype: 'Stamp', Rect: [0, 0, 9, 9] }, twice];
    });
    const notes = await notesOn(doc);
    expect(notes.map(({ kind, box }) => [kind, box.w])).toEqual([['stamp', 200], ['drawing', 200], ['stamp', 9]]);
    expect(new Set(notes.map(({ id }) => id)).size).toBe(3);
  });

  it('comes with who wrote it and what it says', async () => {
    expect(await only(({ note }) => [note('Highlight', RECT, { T: text(' Anna '), Contents: text('Is this right?\rI think not.') })])).toMatchObject({ author: 'Anna', text: 'Is this right?\nI think not.' });
    const silent = await only(({ note }) => [note('Highlight', RECT, { T: text(' '), Contents: text('  ') })]);
    expect(silent).not.toHaveProperty('author');
    expect(silent).not.toHaveProperty('text');
  });

  it('has no comment if it is a link, which only says what it is for people who cannot see it', async () => {
    expect(await only(({ note }) => [note('Link', RECT, { Contents: text('Link to our website') })])).not.toHaveProperty('text');
  });

  it('comes with the name of an attached file', async () => {
    const file = (FS: Record<string, unknown>) => only(({ note }) => [note('FileAttachment', RECT, { FS: { Type: 'Filespec', ...FS }, Contents: text('Numbers') })]);
    expect(await file({ F: text('old.xlsx'), UF: text('Zahlen.xlsx') })).toMatchObject({ file: 'Zahlen.xlsx', text: 'Numbers' });
    expect(await file({ F: text('old.xlsx') })).toMatchObject({ file: 'old.xlsx' });
  });
});

describe('where a note lies', () => {
  it('is every line of the words that are marked or linked', async () => {
    const marks = quads([100, 620, 300, 640], [72, 600, 150, 620]);
    for (const kind of ['Highlight', 'Link']) {
      expect((await only(({ note }) => [note(kind, [72, 600, 300, 640], { QuadPoints: marks })])).shape).toEqual({ areas: [{ x: 100, y: 152, w: 200, h: 20 }, { x: 72, y: 172, w: 78, h: 20 }] });
    }
    // Some apps leave the places out, or write nonsense.
    expect((await only(({ note }) => [note('Highlight', RECT, { QuadPoints: [1, 2, 3] })])).shape).toEqual({ areas: [BOX] });
  });

  it('is where people see it on pages that are turned or cropped', async () => {
    const doc = await pagesWithNotes(({ note }) => [0, 1].map(() => [note('Highlight', RECT, { QuadPoints: quads([100, 600, 300, 640]) })]));
    doc.getPage(0).setRotation(degrees(90));
    doc.getPage(1).setCropBox(50, 92, 400, 600);
    expect((await notesOn(doc, 0))[0]).toMatchObject({ box: { x: 600, y: 100, w: 40, h: 200 }, shape: { areas: [{ x: 600, y: 100, w: 40, h: 200 }] } });
    expect((await notesOn(doc, 1))[0]).toMatchObject({ box: { x: 50, y: 52, w: 200, h: 40 } });
  });

  it('is upright for icons that do not turn with the page', async () => {
    const doc = await pageWithNotes(({ note, drawing }) => [note('Text', [100, 600, 120, 640], { F: 4 | 8 | 16, AP: { N: drawing('0 0 20 40 re f', 20, 40) } })], { rotate: 90 });
    // The upper left corner of the page's own system stays where it is.
    expect((await notesOn(doc))[0]!.box).toEqual({ x: 640, y: 100, w: 20, h: 40 });
  });

  it('is along the lines of a drawing, so that what is between them can be reached', async () => {
    const ink = await only(({ note }) => [note('Ink', RECT, { InkList: [[100, 600, 200, 640], [210, 600, 300, 640, 290, 620]] })]);
    expect(ink).toMatchObject({ box: BOX, shape: { lines: [[100, 192, 200, 152], [210, 192, 300, 152, 290, 172]] } });
    expect((await only(({ note }) => [note('Line', RECT, { L: [100, 600, 300, 640] })])).shape).toEqual({ lines: [[100, 192, 300, 152]] });
    expect((await only(({ note }) => [note('PolyLine', RECT, { Vertices: [100, 600, 200, 640, 300, 600] })])).shape).toEqual({ lines: [[100, 192, 200, 152, 300, 192]] });
    // A closed shape also has the line back to its beginning.
    expect((await only(({ note }) => [note('Polygon', RECT, { Vertices: [100, 600, 200, 640, 300, 600] })])).shape).toEqual({ lines: [[100, 192, 200, 152, 300, 192, 100, 192]] });
    expect((await only(({ note }) => [note('Square', RECT)])).shape).toEqual({ lines: [[100, 152, 300, 152, 300, 192, 100, 192, 100, 152]] });
    expect((await only(({ note }) => [note('Circle', RECT)])).shape.lines![0]!.slice(0, 4)).toEqual([300, 172, expect.closeTo(298.08, 1), expect.closeTo(175.9, 1)]);
  });

  it('is all of its area if it is filled, or if nothing is known about its lines', async () => {
    for (const [kind, more] of [['Square', { IC: [1, 1, 0] }], ['Circle', { IC: [0.5] }], ['Polygon', { IC: [1, 0, 0], Vertices: [100, 600, 200, 640, 300, 600] }], ['Ink', {}], ['Line', { L: [1] }], ['Stamp', {}]] as const) {
      expect((await only(({ note }) => [note(kind, RECT, more)])).shape, kind).toEqual({ areas: [BOX] });
    }
    // A colour without components stands for none.
    expect((await only(({ note }) => [note('Square', RECT, { IC: [] })])).shape.lines).toHaveLength(1);
  });

  it('is the box of a callout and the line that leads to it', async () => {
    const callout = { CL: [110, 610, 150, 630, 180, 630], RD: [80, 0, 0, 10] };
    expect((await only(({ note }) => [note('FreeText', RECT, callout)])).shape).toEqual({ areas: [{ x: 180, y: 152, w: 120, h: 30 }], lines: [[110, 182, 150, 162, 180, 162]] });
    // Without a line, all of its area is the box.
    expect((await only(({ note }) => [note('FreeText', RECT, { RD: [80, 0, 0, 10] })])).shape).toEqual({ areas: [BOX] });
    expect((await only(({ note }) => [note('FreeText', RECT, { ...callout, RD: [150, 0, 80, 0] })])).shape).toEqual({ areas: [BOX] });
  });

  it('is its area if it was moved by an app that forgot about its lines', async () => {
    expect((await only(({ note }) => [note('Ink', RECT, { InkList: [[400, 100, 500, 140]] })])).shape).toEqual({ areas: [BOX] });
    expect((await only(({ note }) => [note('Link', RECT, { QuadPoints: quads([400, 100, 500, 140]) })])).shape).toEqual({ areas: [BOX] });
  });

  it('can be changed, unless it belongs to words', async () => {
    const gripOf = async (kind: string, more = {}): Promise<NoteInfo['grip']> => (await only(({ note }) => [note(kind, RECT, more)])).grip;
    for (const kind of ['Highlight', 'Underline', 'Squiggly', 'StrikeOut']) expect(await gripOf(kind), kind).toBe('none');
    for (const kind of ['Text', 'FileAttachment', 'Caret']) expect(await gripOf(kind), kind).toBe('move');
    for (const kind of ['Ink', 'Line', 'Square', 'Stamp', 'FreeText', 'Link', 'Redact', 'Screen']) expect(await gripOf(kind), kind).toBe('resize');
    expect(await gripOf('Link', { QuadPoints: quads([100, 620, 300, 640], [100, 600, 150, 620]) })).toBe('none');
    // Things that keep their size or stay upright cannot be stretched.
    expect(await gripOf('Stamp', { F: 8 })).toBe('move');
    const turned = await pageWithNotes(({ note }) => [note('Stamp', RECT, { F: 16 }), note('Stamp', RECT)], { rotate: 90 });
    expect((await notesOn(turned)).map(({ grip }) => grip)).toEqual(['move', 'resize']);
  });

  it('says when viewers draw an icon of their own', async () => {
    // They do so in the upper left corner, and even without any room for it.
    for (const rect of [[100, 600, 300, 640], [100, 640, 100, 640]]) expect(await only(({ note }) => [note('Text', rect)])).toMatchObject({ isIcon: true, box: { x: 100, y: 152, w: 20, h: 20 } });
    const isIcon = async (kind: string, hasDrawing: boolean): Promise<boolean | undefined> =>
      (await only(({ note, drawing }) => [note(kind, [100, 600, 120, 620], hasDrawing ? { AP: { N: drawing('0 0 20 20 re f', 20, 20) } } : {})])).isIcon;
    expect([await isIcon('Text', false), await isIcon('Text', true), await isIcon('FileAttachment', false), await isIcon('Stamp', false)]).toEqual([true, undefined, true, undefined]);
  });
});

describe('a link', () => {
  const link = (make: (tools: NoteTools) => Record<string, unknown>): Promise<NoteInfo> => only((tools) => [tools.note('Link', RECT, make(tools))]);

  it('says which address it opens', async () => {
    expect(await link(() => ({ A: { S: 'URI', URI: text('https://example.com/a?b=1') } }))).toMatchObject({ kind: 'link', url: 'https://example.com/a?b=1' });
  });

  it('says to which page it leads', async () => {
    const doc = await pagesWithNotes(({ note }) => [[], [], [note('Link', RECT), note('Link', RECT), note('Link', RECT), note('Link', RECT), note('Link', RECT)]]);
    const [first, second] = doc.getPages().map(({ ref }) => ref);
    const targets = [{ Dest: [second, 'XYZ', null, null, null] }, { A: { S: 'GoTo', D: [first, 'Fit'] } }, { Dest: text('chapter') }, { A: { S: 'GoTo', D: text('nowhere') } }, { A: { S: 'Launch', F: text('other.pdf') } }];
    annotationsOf(doc, 2).forEach((link, i) => give(link, targets[i]!));
    give(doc.catalog, { Names: { Dests: { Names: [text('chapter'), { D: [second, 'Fit'] }] } } });
    const notes = await notesOn(doc, 2);
    expect(notes.map(({ page }) => page)).toEqual([1, 0, 1, undefined, undefined]);
    expect(notes.every(({ url }) => url === undefined)).toBe(true);
  });
});

describe('a conversation', () => {
  it('is one thing: a note with the answers to it', async () => {
    const doc = await pageWithNotes(({ note }) => {
      const root = note('Highlight', RECT, { T: text('Anna'), Contents: text('Is this right?') });
      const answer = note('Text', [100, 600, 120, 620], { IRT: root, F: 30, T: text('Ben'), Contents: text('Yes.') });
      // Not every app hides them.
      const second = note('Text', [100, 600, 120, 620], { IRT: answer, RT: 'R', T: text('Anna'), Contents: text('Thank you') });
      const status = note('Text', [0, 0, 20, 20], { IRT: root, StateModel: text('Review'), State: text('Accepted'), T: text('Ben'), Contents: text('Accepted set by Ben') });
      return [root, answer, second, status, note('Popup', [320, 600, 500, 700], { Parent: root }), note('Text', [0, 0, 20, 20], { IRT: answer })];
    });
    const notes = await notesOn(doc);
    expect(notes).toHaveLength(1);
    // What nobody wrote anything into is no answer, and neither is a mark that someone has dealt with it.
    expect(notes[0]).toMatchObject({ kind: 'highlight', box: BOX, text: 'Is this right?', replies: [{ author: 'Ben', text: 'Yes.' }, { author: 'Anna', text: 'Thank you' }] });
  });

  it('can be about several markings that belong together', async () => {
    // "Replace these words": a caret with the new words, and the old ones crossed out.
    const doc = await pageWithNotes(({ note }) => {
      const caret = note('Caret', [300, 600, 310, 610], { Contents: text('new words') });
      return [note('StrikeOut', [100, 600, 300, 640], { IRT: caret, RT: 'Group', QuadPoints: quads([100, 600, 300, 640]), Contents: text('old words') }), caret];
    });
    const [note, ...others] = await notesOn(doc);
    expect(others).toEqual([]);
    expect(note).toMatchObject({ kind: 'insertion', text: 'new words', box: { x: 100, y: 152, w: 210, h: 40 }, shape: { areas: [{ x: 300, y: 182, w: 10, h: 10 }, BOX] }, grip: 'none' });
    expect(note).not.toHaveProperty('replies');
  });

  it('can go round in circles in damaged files', async () => {
    const doc = await pageWithNotes(({ note, context }) => {
      const [a, b] = [note('Stamp', RECT), note('Stamp', RECT)];
      give(context.lookup(a, PDFDict), { IRT: b });
      give(context.lookup(b, PDFDict), { IRT: a });
      return [a, b, note('Ink', RECT, { IRT: 5 })];
    });
    expect((await notesOn(doc)).map(({ kind }) => kind)).toEqual(['stamp', 'drawing']);
  });
});
