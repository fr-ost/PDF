/** What is added lies on top: also of fields, stamps and notes, which viewers draw above the page. */
import { PDFArray, PDFDict, PDFDocument, PDFName, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { DocumentEdits, EditorObject } from '@/pdf/engines/annotations';
import { exportEdits } from '@/pdf/engines/editorExport';
import { FormReader, textOf } from '@/pdf/forms/fields';
import type { Answers } from '@/pdf/forms/model';
import { FontStore } from '@/pdf/text/content';
import { makeJpeg, makePng, source } from '../helpers/fixtures';
import { FLAG, makeForm, string, widgetsOf, type FormTools } from '../helpers/forms';
import { renderPage } from '../helpers/pdfjs';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

/** A picture that is blue all over. */
const filled: Parameters<typeof makePng>[2] = (ctx) => {
  ctx.fillStyle = BLUE;
  ctx.fillRect(0, 0, 40, 40);
};

type Entries = Record<string, unknown>;
type Added<T = EditorObject> = T extends EditorObject ? Omit<T, 'id' | 'page' | 'opacity'> & { opacity?: number } : never;

/** Every field and note of these tests is here: 200 × 40 points, 100 from the left and 100 from the top. */
const Rect = [100, 652, 300, 692];
const BOX = { x: 100, y: 100, w: 200, h: 40 };
const WHITE = [255, 255, 255];
const BLUE = '#0000ff';
/** A light green field with a frame. */
const MK = { BG: [0.8, 1, 0.8], BC: [0.5] };
const GREEN = [204, 255, 204];

const add = async (doc: PDFDocument, objects: Added[], more: { answers?: Answers; assets?: Record<string, unknown>; isFinal?: boolean } = {}): Promise<{ doc: PDFDocument; bytes: Uint8Array }> => {
  const edits: DocumentEdits = { objects: objects.map((object, i) => ({ id: `o${i}`, page: 0, opacity: 1, ...object }) as EditorObject), assets: (more.assets ?? {}) as never, pages: more.answers && { 0: { fields: more.answers } }, isFinal: more.isFinal };
  const bytes = await exportEdits(source(await doc.save({ updateFieldAppearances: false })), edits, { loadCMap, loadFontFile });
  return { bytes, doc: await PDFDocument.load(bytes, { updateMetadata: false }) };
};
const fieldNames = async (doc: PDFDocument, page = 0): Promise<string[]> => (await new FormReader(doc, new FontStore(loadCMap)).page(page)).map(({ field }) => field.name);
const annotations = (doc: PDFDocument): string[] => widgetsOf(doc).map((dict) => String(dict.get(PDFName.of('Subtype'))));

/** Colours in an area of the first page. */
async function colors(bytes: Uint8Array, { x, y, w, h }: typeof BOX): Promise<number[][]> {
  const page = await renderPage(bytes, 1, 2);
  const found: number[][] = [];
  for (let at = x; at < x + w; at += 0.5) for (let down = y; down < y + h; down += 0.5) found.push(page.pixel(at, down).slice(0, 3));
  return found;
}
/** Counts where a page looks different. */
async function differences(before: Uint8Array, after: Uint8Array): Promise<number> {
  const [a, b] = [(await renderPage(before)).data, (await renderPage(after)).data];
  let count = 0;
  for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some((j) => Math.abs(a[i + j]! - b[i + j]!) > 48)) count++;
  return count;
}
const isBlue = ([r, g, b]: number[]): boolean => b! > 150 && r! < 110 && g! < 110;
const isDark = (color: number[]): boolean => Math.max(...color) < 110;
const isColor = (wanted: readonly number[]) => (color: number[]): boolean => color.every((value, i) => Math.abs(value - wanted[i]!) < 4);

/** How the field looks while it is empty. */
const background = ({ drawing }: FormTools, w = 200, h = 40): Entries => ({ N: drawing(`0.8 1 0.8 rg 0 0 ${w} ${h} re f 0.5 G 0.5 0.5 ${w - 1} ${h - 1} re s /Tx BMC EMC`, w, h) });
const textField = (tools: FormTools, more: Entries = {}): PDFRef => tools.widget({ T: string('name'), FT: 'Tx', Rect, MK, ...(more.MK ? {} : { AP: background(tools) }), ...more });
const form = (more: Entries = {}): Promise<PDFDocument> => makeForm((tools) => [[textField(tools, more)]]);
const whiteout = (box: Partial<typeof BOX> = {}, opacity = 1): Added => ({ type: 'whiteout', color: '#ffffff', ...BOX, ...box, opacity });
const text = (words: string, x = 110, y = 105): Added => ({ type: 'text', x, y, align: 'left', chars: [...words].map((c) => ({ text: c, style: 0 })), styles: [{ font: 'arimo-regular', size: 20, color: BLUE, opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0 }] });
const stroke: Added = { type: 'draw', points: [110, 120, 150, 130, 200, 110, 290, 120], color: BLUE, width: 3 };

describe('something added over a field', () => {
  it('covers it and its answer', async () => {
    const { doc, bytes } = await add(await form(), [whiteout({ x: 90, y: 90, w: 220, h: 60 })], { answers: { name: ['Secret'] } });
    expect((await colors(bytes, BOX)).every(isColor(WHITE))).toBe(true);
    // There is nothing left that could be filled in.
    expect(await fieldNames(doc)).toEqual([]);
    expect(doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray).size()).toBe(0);
  });

  it('covers only a part of it when it is that large', async () => {
    const { bytes } = await add(await form(), [whiteout({ x: 200 })], { answers: { name: ['Ann'] } });
    expect((await colors(bytes, { x: 202, y: 102, w: 97, h: 36 })).every(isColor(WHITE))).toBe(true);
    const rest = await colors(bytes, { x: 102, y: 102, w: 90, h: 36 });
    expect(rest.filter(isDark).length).toBeGreaterThan(50);
    expect(rest.filter(isColor(GREEN)).length).toBeGreaterThan(2000);
  });

  it('is seen on its background', async () => {
    const picture = { type: 'image', assetId: 'p', x: 110, y: 110, w: 20, h: 20 } as const;
    for (const [object, assets] of [[text('Text'), {}], [stroke, {}], [picture, { p: { kind: 'png', bytes: makePng(40, 40, filled), width: 40, height: 40 } }], [{ type: 'mark', mark: 'dot', color: BLUE, x: 110, y: 105, w: 30, h: 30 }, {}], [{ type: 'signature', strokes: [[0, 0.5, 1, 0.5]], strokeRatio: 0.1, color: BLUE, ...BOX }, {}]] as [Added, Record<string, unknown>][]) {
      const { doc, bytes } = await add(await form(), [object], { assets });
      const inside = await colors(bytes, BOX);
      expect(inside.filter(isBlue).length, object.type).toBeGreaterThan(100);
      expect(inside.filter(isColor(GREEN)).length, object.type).toBeGreaterThan(5000);
      expect(await fieldNames(doc), object.type).toEqual([]);
    }
  });

  it('leaves it open for answers when it hides nothing of it', async () => {
    const see = { MK: {} };
    for (const [name, more, object] of [
      ['text', see, text('Text')], ['stroke', see, stroke], ['next to it', {}, whiteout({ y: 60, h: 43 })], ['a frame', {}, { type: 'rect', stroke: BLUE, strokeWidth: 2, fill: null, x: 97, y: 97, w: 206, h: 46 }],
      ['see-through', see, whiteout({}, 0.4)], ['a link', {}, { type: 'link', url: 'example.com', ...BOX }],
    ] as [string, Entries, Added][]) {
      const { doc } = await add(await form(more), [object], { answers: { name: ['Ann'] } });
      expect(await fieldNames(doc), name).toEqual(['name']);
    }
  });

  it('takes it away even if it looks empty', async () => {
    const { doc } = await add(await form({ MK: {} }), [whiteout()]);
    expect(await fieldNames(doc)).toEqual([]);
  });

  it('is about the lines themselves, not about the area they are in', async () => {
    const fields = await makeForm((tools) => [[['a', 100, 700], ['b', 250, 600], ['c', 300, 700]].map(([T, x, y]) => tools.widget({ T: string(T as string), FT: 'Tx', Rect: [x, y, (x as number) + 100, (y as number) + 20], MK, AP: background(tools, 100, 20) }))]);
    // It crosses only the second one, but all of them are between its ends.
    const { doc, bytes } = await add(fields, [{ type: 'line', x1: 50, y1: 100, x2: 450, y2: 260, color: BLUE, width: 2 }]);
    expect(await fieldNames(doc)).toEqual(['a', 'c']);
    expect((await colors(bytes, { x: 251, y: 173, w: 98, h: 18 })).filter(isBlue).length).toBeGreaterThan(50);
  });
});

describe('a field that becomes part of its page', () => {
  it('leaves the others of its group as they are', async () => {
    const buttons = await makeForm(({ field, widget, drawing }) => {
      const group = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio, Opt: ['small', 'medium', 'large'].map(string), V: '1' });
      return [[0, 1, 2].map((i) => widget({ Rect: [100 + 50 * i, 652, 120 + 50 * i, 672], AS: i === 1 ? '1' : 'Off', AP: { N: { [String(i)]: drawing('0 0 1 rg 0 0 20 20 re f', 20, 20), Off: drawing('0.8 1 0.8 rg 0 0 20 20 re f', 20, 20) } } }, group))];
    });
    const { doc, bytes } = await add(buttons, [{ type: 'mark', mark: 'cross', color: '#ff0000', x: 100, y: 120, w: 20, h: 20 }]);
    const [first, second] = widgetsOf(doc);
    expect(widgetsOf(doc)).toHaveLength(2);
    const group = first!.lookup(PDFName.of('Parent'), PDFDict);
    expect(second!.lookup(PDFName.of('Parent'))).toBe(group);
    expect(group.lookup(PDFName.of('Kids'), PDFArray).size()).toBe(2);
    expect(group.lookup(PDFName.of('Opt'), PDFArray).asArray().map(textOf)).toEqual(['medium', 'large']);
    // The one that is gone still looks the same below the mark.
    expect((await colors(bytes, { x: 101, y: 121, w: 18, h: 18 })).filter(isColor(GREEN)).length).toBeGreaterThan(400);
    expect((await colors(bytes, { x: 151, y: 121, w: 18, h: 18 })).every(isBlue)).toBe(true);
  });

  it('looks the same as before, however it is turned', async () => {
    for (const rotate of [0, 90, 180, 270]) for (const R of [0, 90, 180, 270]) {
      const doc = await makeForm((tools) => [[textField(tools, { Rect: [100, 500, 220, 600], MK: { ...MK, R } })]]);
      doc.getPage(0).node.set(PDFName.of('Rotate'), doc.context.obj(rotate));
      const answers = { name: ['Turned'] };
      const before = await renderPage((await add(doc, [], { answers })).bytes, 1, 1);
      const [w, h] = rotate % 180 ? [792, 612] : [612, 792];
      // It is on everything, but can hardly be seen.
      const { bytes, doc: saved } = await add(doc, [{ type: 'mark', mark: 'dot', color: '#ccffcc', x: 0, y: 0, w, h, opacity: 0.05 }], { answers });
      expect(await fieldNames(saved)).toEqual([]);
      const after = await renderPage(bytes, 1, 1);
      let different = 0;
      for (let x = 0; x < w; x += 2) for (let y = 0; y < h; y += 2) if (after.pixel(x, y).some((value, i) => Math.abs(value - before.pixel(x, y)[i]!) > 24)) different++;
      expect(different, `page ${rotate}, field ${R}`).toBe(0);
    }
  });

  it('is drawn first if the form leaves that to other apps', async () => {
    const undrawn = await makeForm((tools) => [[textField(tools, { V: string('Old answer') })]], { NeedAppearances: true });
    const { bytes, doc } = await add(undrawn, [text('X', 270)]);
    expect(await fieldNames(doc)).toEqual([]);
    const inside = await colors(bytes, BOX);
    expect(inside.filter(isDark).length).toBeGreaterThan(100);
    expect(inside.filter(isColor(GREEN)).length).toBeGreaterThan(5000);
  });

  it('is gone from the order in which the form calculates', async () => {
    const doc = await makeForm((tools) => [[textField(tools), tools.widget({ T: string('sum'), FT: 'Tx', Rect: [100, 400, 200, 420] })]]);
    const fields = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray);
    doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('CO'), doc.context.obj([...fields.asArray()]));
    const { doc: saved } = await add(doc, [whiteout()]);
    const order = saved.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('CO'), PDFArray);
    expect(order.asArray().map((ref) => textOf((saved.context.lookup(ref) as PDFDict).get(PDFName.of('T'))))).toEqual(['sum']);
  });
});

describe('something added over a note or a stamp', () => {
  const noted = (more: Entries, others: (tools: FormTools, note: PDFRef) => PDFRef[] = () => []): Promise<PDFDocument> =>
    makeForm((tools) => {
      const note = tools.context.register(tools.context.obj({ Type: 'Annot', Rect, F: 4, AP: { N: tools.drawing('1 0 0 rg 0 0 200 40 re f', 200, 40) }, ...more } as never) as PDFObject);
      return [[note, ...others(tools, note)]];
    });

  it('covers it', async () => {
    const { doc, bytes } = await add(await noted({ Subtype: 'FreeText', Contents: string('Typed') }), [whiteout()]);
    expect((await colors(bytes, BOX)).every(isColor(WHITE))).toBe(true);
    expect(annotations(doc)).toEqual([]);
  });

  it('is seen on it', async () => {
    const { doc, bytes } = await add(await noted({ Subtype: 'Stamp' }), [text('Text')]);
    const inside = await colors(bytes, BOX);
    expect(inside.filter(isBlue).length).toBeGreaterThan(100);
    expect(inside.filter(isColor([255, 0, 0])).length).toBeGreaterThan(5000);
    expect(annotations(doc)).toEqual([]);
  });

  it('does not lose what someone wrote about it', async () => {
    const reply = (tools: FormTools, IRT: PDFRef): PDFRef[] => [tools.context.register(tools.context.obj({ Type: 'Annot', Subtype: 'Text', Rect: [0, 0, 0, 0], IRT, Contents: string('I agree') } as never) as PDFObject)];
    for (const [more, others, left] of [
      [{ Subtype: 'Highlight', QuadPoints: [100, 692, 300, 692, 100, 652, 300, 652], C: [1, 0, 0], Contents: string('Check this') }, undefined, ['/Highlight']],
      [{ Subtype: 'Square', C: [1, 0, 0], IC: [1, 0, 0] }, reply, ['/Square', '/Text']],
    ] as [Entries, typeof reply | undefined, string[]][]) {
      const { doc, bytes } = await add(await noted(more, others), [whiteout()]);
      expect((await colors(bytes, BOX)).every(isColor(WHITE)), String(more.Subtype)).toBe(true);
      expect(annotations(doc)).toEqual(left);
    }
  });

  it('takes a comment away that it covers, but not files or links', async () => {
    const popup = (tools: FormTools, Parent: PDFRef): PDFRef[] => [tools.context.register(tools.context.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [400, 600, 500, 700], Parent } as never) as PDFObject)];
    expect(annotations((await add(await noted({ Subtype: 'Text', Contents: string('Hm') }, popup), [whiteout()])).doc)).toEqual([]);
    for (const Subtype of ['FileAttachment', 'Link']) expect(annotations((await add(await noted({ Subtype }), [whiteout()])).doc)).toEqual([`/${Subtype}`]);
    // Something that is only next to it does nothing.
    expect(annotations((await add(await noted({ Subtype: 'Text' }, popup), [whiteout({ w: 40 })])).doc)).toEqual(['/Text', '/Popup']);
  });

  it('is above everything that was above the note as well', async () => {
    const above = ({ context, drawing }: FormTools): PDFRef[] => [context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [250, 652, 350, 692], F: 4, AP: { N: drawing('0 1 0 rg 0 0 100 40 re f', 100, 40) } } as never) as PDFObject)];
    // The picture is on the second stamp, which stays above the first one.
    const { doc, bytes } = await add(await noted({ Subtype: 'Stamp' }, above), [text('X', 320)]);
    expect(annotations(doc)).toEqual([]);
    expect((await colors(bytes, { x: 252, y: 102, w: 46, h: 36 })).every(isColor([0, 255, 0]))).toBe(true);
    expect((await colors(bytes, { x: 102, y: 102, w: 146, h: 36 })).every(isColor([255, 0, 0]))).toBe(true);
  });

  it('can be a photo as well', async () => {
    const { bytes } = await add(await noted({ Subtype: 'Stamp' }), [{ type: 'image', assetId: 'p', ...BOX }], { assets: { p: { kind: 'jpeg', bytes: makeJpeg(40, 40, 95, filled), width: 40, height: 40 } } });
    expect((await colors(bytes, { x: 101, y: 101, w: 198, h: 38 })).every(isBlue)).toBe(true);
  });
});

describe('a place for a signature', () => {
  const signatureField = (more: Entries = {}): Promise<PDFDocument> => makeForm(({ widget }) => [[widget({ T: string('signature'), FT: 'Sig', Rect, ...more }), widget({ T: string('other'), FT: 'Sig', Rect: [100, 300, 300, 340] })]]);
  const signature: Added = { type: 'signature', strokes: [[0, 0.5, 1, 0.5]], strokeRatio: 0.1, color: BLUE, x: 150, y: 105, w: 80, h: 30 };
  const places = (doc: PDFDocument): unknown[] => widgetsOf(doc).map((dict) => textOf(dict.get(PDFName.of('T'))));

  it('is used up by one', async () => {
    const { doc, bytes } = await add(await signatureField(), [signature]);
    expect(places(doc)).toEqual(['other']);
    expect((await colors(bytes, BOX)).filter(isBlue).length).toBeGreaterThan(100);
  });

  it('waits for one until then', async () => {
    const { doc } = await add(await signatureField(), [{ ...signature, y: 400 }]);
    expect(places(doc)).toEqual(['signature', 'other']);
  });
});

describe('a final copy', () => {
  const note = ({ context, drawing }: FormTools, Subtype: string, x: number, more: Entries = {}): PDFRef =>
    context.register(context.obj({ Type: 'Annot', Subtype, Rect: [x, 500, x + 40, 540], F: 4, AP: { N: drawing('1 0 0 rg 0 0 40 40 re f', 40, 40) }, ...more } as never) as PDFObject);

  it('looks the same and has no form any more', async () => {
    const answers = { name: ['Ann'], hidden: ['1'] };
    const doc = await makeForm((tools) => [[
      textField(tools),
      tools.widget({ T: string('hidden'), FT: 'Tx', Rect: [100, 300, 200, 320], F: 2, MK }),
      tools.widget({ T: string('agree'), FT: 'Btn', Rect: [350, 660, 370, 680], AS: 'Yes', AP: { N: { Yes: tools.drawing('0 0 1 rg 0 0 20 20 re f', 20, 20), Off: tools.drawing('1 0 0 rg 0 0 20 20 re f', 20, 20) } } }),
      tools.widget({ T: string('signature'), FT: 'Sig', Rect: [100, 200, 300, 240] }),
      note(tools, 'Stamp', 100),
    ]]);
    const { doc: saved, bytes } = await add(doc, [], { answers, isFinal: true });
    expect(saved.catalog.has(PDFName.of('AcroForm'))).toBe(false);
    expect(annotations(saved)).toEqual([]);
    expect(await differences((await add(doc, [], { answers })).bytes, bytes)).toBe(0);
    // Nobody could see the answer to a hidden field, so it is not in the copy either.
    expect((await colors(bytes, { x: 100, y: 472, w: 100, h: 20 })).every(isColor(WHITE))).toBe(true);
  });

  it('keeps links, files and what people wrote', async () => {
    const doc = await makeForm((tools) => [[
      note(tools, 'Link', 50), note(tools, 'FileAttachment', 100), note(tools, 'Text', 150, { Contents: string('Hm') }), note(tools, 'Highlight', 200, { Contents: string('Check') }), note(tools, 'FreeText', 250, { Contents: string('Typed') }),
    ]]);
    const { doc: saved, bytes } = await add(doc, [], { isFinal: true });
    expect(annotations(saved)).toEqual(['/Link', '/FileAttachment', '/Text', '/Highlight']);
    expect((await colors(bytes, { x: 252, y: 254, w: 36, h: 36 })).every(isColor([255, 0, 0]))).toBe(true);
  });

  it('has no buttons that only work in the form', async () => {
    const button = (tools: FormTools, x: number, more: Entries): PDFRef => tools.widget({ T: string(`b${x}`), FT: 'Btn', Ff: FLAG.push, Rect: [x, 500, x + 40, 540], AP: { N: tools.drawing('1 0 0 rg 0 0 40 40 re f', 40, 40) }, ...more });
    const A = { S: 'ResetForm' };
    const page = { S: 'URI', URI: string('https://example.com') };
    // The first one would be printed, the second one would not. The third one does nothing: it is a picture. The last one also works without the form.
    const { bytes, doc } = await add(await makeForm((tools) => [[button(tools, 100, { F: 4, A }), button(tools, 200, { F: 0, A }), button(tools, 300, { F: 0 }), button(tools, 400, { F: 0, A: page })]]), [], { isFinal: true });
    for (const [x, color] of [[102, [255, 0, 0]], [202, WHITE], [302, [255, 0, 0]], [402, [255, 0, 0]]] as const) expect((await colors(bytes, { x, y: 254, w: 36, h: 36 })).every(isColor(color)), String(x)).toBe(true);
    const [link, ...others] = widgetsOf(doc);
    expect(others).toEqual([]);
    expect(link!.get(PDFName.of('Subtype'))).toBe(PDFName.of('Link'));
    expect(textOf(link!.lookup(PDFName.of('A'), PDFDict).get(PDFName.of('URI')))).toBe('https://example.com');
    expect(link!.lookup(PDFName.of('Rect'), PDFArray).asArray().map(String)).toEqual(['400', '500', '440', '540']);
  });

  it('runs no scripts of the form any more', async () => {
    const doc = await makeForm((tools) => [[textField(tools)]]);
    const JS = { S: 'JavaScript', JS: string('this.getField("name").value = 1') };
    doc.catalog.set(PDFName.of('Names'), doc.context.obj({ JavaScript: { Names: [string('a'), JS] }, Dests: { Names: [] } } as never));
    doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj(JS as never));
    doc.catalog.set(PDFName.of('AA'), doc.context.obj({ WS: JS } as never));
    const { doc: saved } = await add(doc, [], { isFinal: true });
    expect(['OpenAction', 'AA'].filter((key) => saved.catalog.has(PDFName.of(key)))).toEqual([]);
    expect(saved.catalog.lookup(PDFName.of('Names'), PDFDict).keys().map(String)).toEqual(['/Dests']);
  });

  it('shows a field that the form has never drawn', async () => {
    const { bytes } = await add(await form({ AP: undefined }), [], { isFinal: true });
    expect((await colors(bytes, { x: 102, y: 102, w: 196, h: 36 })).every(isColor(GREEN))).toBe(true);
  });

  it('has fields above everything else, as viewers show them', async () => {
    const doc = await makeForm((tools) => [[textField(tools, { Rect: [100, 500, 140, 540] }), note(tools, 'Square', 90)]]);
    const { bytes } = await add(doc, [], { isFinal: true });
    expect((await colors(bytes, { x: 102, y: 254, w: 36, h: 36 })).every(isColor(GREEN))).toBe(true);
    expect((await colors(bytes, { x: 91, y: 254, w: 8, h: 36 })).every(isColor([255, 0, 0]))).toBe(true);
  });

  /** Notes that say what they look like in words. */
  const undrawn: [string, Entries][] = [
    ['Highlight', { QuadPoints: [100, 540, 300, 540, 100, 500, 300, 500, 100, 490, 200, 490, 100, 460, 200, 460], C: [1, 0.8, 0], CA: 0.5 }],
    ['Underline', { QuadPoints: [100, 540, 300, 540, 100, 500, 300, 500], C: [0, 0, 1] }],
    ['Squiggly', { QuadPoints: [100, 540, 300, 540, 100, 500, 300, 500] }],
    ['StrikeOut', { QuadPoints: [100, 540, 300, 540, 100, 500, 300, 500], C: [1, 0, 0] }],
    ['Square', { C: [1, 0, 0], IC: [0, 1, 1], BS: { W: 4 } }],
    ['Circle', { C: [0.5], BS: { W: 3 } }],
    ['Line', { L: [110, 510, 290, 530], C: [0, 0.5, 0, 0], BS: { W: 5 } }],
    ['PolyLine', { Vertices: [110, 510, 200, 535, 290, 505], C: [0, 0, 1], BS: { W: 2 } }],
    ['Polygon', { Vertices: [110, 510, 200, 535, 290, 505, 110, 510], IC: [1, 1, 0], C: [0, 0, 1], BS: { W: 2 } }],
    ['Ink', { InkList: [[110, 510, 150, 530, 190, 510], [200, 505, 280, 535]], C: [0, 0.6, 0], BS: { W: 3 } }],
  ];
  it.each(undrawn)('keeps a %s that was never drawn', async (Subtype, more) => {
    const doc = await makeForm(({ context }) => [[context.register(context.obj({ Type: 'Annot', Subtype, Rect: [100, 500, 300, 540], F: 4, ...more } as never) as PDFObject)]]);
    // Something below it, to see how it mixes.
    doc.getPage(0).drawRectangle({ x: 150, y: 450, width: 50, height: 100 });
    const before = (await add(doc, [])).bytes;
    const { doc: saved, bytes } = await add(doc, [], { isFinal: true });
    expect(annotations(saved)).toEqual([]);
    doc.getPage(0).node.delete(PDFName.of('Annots'));
    const size = await differences(before, (await add(doc, [])).bytes);
    expect(size).toBeGreaterThan(80);
    // Thin slanted lines can be smoothed differently.
    expect(await differences(before, bytes)).toBeLessThan(size / 5);
  });

  it('keeps a text that was never drawn', async () => {
    const write = async (more: Entries): Promise<number[][]> => {
      const doc = await makeForm(({ context }) => [[context.register(context.obj({ Type: 'Annot', Subtype: 'FreeText', Rect: [100, 480, 300, 540], F: 4, DA: string('0 0 1 rg /Helv 14 Tf'), C: [1, 1, 0], Contents: string('A note in two\nlines'), ...more } as never) as PDFObject)]]);
      return colors((await add(doc, [], { isFinal: true })).bytes, { x: 101, y: 253, w: 198, h: 58 });
    };
    const inside = await write({});
    expect(inside.filter(isBlue).length).toBeGreaterThan(300);
    expect(inside.filter(isColor([255, 255, 0])).length).toBeGreaterThan(20000);
    // The same, but something can be seen through it, or everything.
    expect((await write({ CA: 0.5 })).filter(isColor([255, 255, 127])).length).toBeGreaterThan(20000);
    expect((await write({ CA: 0 })).every(isColor(WHITE))).toBe(true);
  });

  it('leaves what only some apps can draw', async () => {
    const doc = await makeForm(({ context }) => [[context.register(context.obj({ Type: 'Annot', Subtype: 'Stamp', Name: 'Approved', Rect: [100, 500, 300, 540], F: 4 } as never) as PDFObject)]]);
    expect(annotations((await add(doc, [], { isFinal: true })).doc)).toEqual(['/Stamp']);
  });

  it('does not mix a marking with the page twice', async () => {
    const doc = await makeForm((tools) => [[note(tools, 'Highlight', 100, { QuadPoints: [100, 540, 140, 540, 100, 500, 140, 500], AP: { N: tools.drawing('/G gs 1 1 0 rg 0 0 40 40 re f', 40, 40, { ExtGState: { G: { BM: 'Multiply' } } }) } })]]);
    const { doc: saved, bytes } = await add(doc, [], { isFinal: true });
    expect(saved.getPage(0).node.Resources()!.lookup(PDFName.of('ExtGState'), PDFDict).keys()).toEqual([]);
    expect(await differences((await add(doc, [])).bytes, bytes)).toBe(0);
  });

  it('leaves what would look different on the page itself', async () => {
    // It shows the opposite of the paper below it. The page itself knows nothing about paper.
    const doc = await makeForm((tools) => [[note(tools, 'Caret', 100, { AP: { N: tools.drawing('/G gs 1 1 0 rg 0 0 40 40 re f', 40, 40, { ExtGState: { G: { BM: 'Difference' } } }) } })]]);
    doc.getPage(0).node.set(PDFName.of('Group'), doc.context.obj({ S: 'Transparency', CS: 'DeviceRGB', I: true }));
    const { doc: saved, bytes } = await add(doc, [], { isFinal: true });
    expect(annotations(saved)).toEqual(['/Caret']);
    expect((await colors(bytes, { x: 102, y: 254, w: 36, h: 36 })).every(isColor([0, 0, 255]))).toBe(true);
  });

  it('has notes upright that are upright on a turned page', async () => {
    for (const rotate of [90, 180, 270]) {
      // Blue on the left and red on the right, from the corner at 300, 400 to the right and down.
      const doc = await makeForm((tools) => [[note(tools, 'Stamp', 0, { Rect: [300, 360, 380, 400], F: 4 | 16, AP: { N: tools.drawing('0 0 1 rg 0 0 40 40 re f 1 0 0 rg 40 0 40 40 re f', 80, 40) } })]]);
      doc.getPage(0).node.set(PDFName.of('Rotate'), doc.context.obj(rotate));
      const { bytes } = await add(doc, [], { isFinal: true });
      const [x, y] = { 90: [400, 300], 180: [312, 400], 270: [392, 312] }[rotate]!;
      expect((await colors(bytes, { x: x! + 2, y: y! + 2, w: 36, h: 36 })).every(isBlue), String(rotate)).toBe(true);
      expect((await colors(bytes, { x: x! + 42, y: y! + 2, w: 36, h: 36 })).every(isColor([255, 0, 0])), String(rotate)).toBe(true);
    }
  });
});
