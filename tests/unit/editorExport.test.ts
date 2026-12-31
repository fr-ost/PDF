/** Saving what was done in the editor: changed text and pictures, and everything that was added. */
import { PDFDict, PDFDocument, PDFName, PDFString, type PDFContext, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { pointsToSvgPath, type EditorObject, type TextObject } from '@/pdf/engines/annotations';
import { exportEdits } from '@/pdf/engines/editorExport';
import type { EditedChar, StyleInfo } from '@/pdf/text/model';
import { openPage, original, pageWith, plain, replace, texts } from '../helpers/editing';
import { makeJpeg, makePng, makeTextPdf, source } from '../helpers/fixtures';
import { makeForm, string, widgetsOf } from '../helpers/forms';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';
import { PNG_1X1 } from '../helpers/pictures';
import { helvetica, latin1, rawPdf } from '../helpers/rawPdf';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

const files = { loadCMap, loadFontFile };
const look = (extra: Partial<StyleInfo> = {}): StyleInfo => ({ font: 'arimo-regular', size: 20, color: '#0000ff', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0, ...extra });
const chars = (text: string, style = 0): EditedChar[] => [...text].map((c) => ({ text: c, style }));
const text = (value: string, extra: Partial<TextObject> = {}): TextObject => ({ id: 't', page: 0, type: 'text', x: 40, y: 40, opacity: 1, align: 'left', chars: chars(value), styles: [look()], ...extra });
const add = async (bytes: Uint8Array, objects: EditorObject[], assets = {}): Promise<Uint8Array> => exportEdits(source(bytes), { objects, assets }, files);
const open = async (bytes: Uint8Array): ReturnType<typeof openPage> => openPage(await PDFDocument.load(bytes, { updateMetadata: false }));

/** Counts pixels of a colour in an area. */
async function count(bytes: Uint8Array, [x0, y0, x1, y1]: [number, number, number, number], matches: (r: number, g: number, b: number) => boolean): Promise<number> {
  const page = await renderPage(bytes, 1, 2);
  let n = 0;
  for (let x = x0; x < x1; x += 0.5) for (let y = y0; y < y1; y += 0.5) if (matches(...(page.pixel(x, y).slice(0, 3) as [number, number, number]))) n++;
  return n;
}
const isBlue = (r: number, g: number, b: number): boolean => b > 150 && r < 110 && g < 110;

describe('added text', () => {
  it('stands where it was put, even on rotated pages', async () => {
    const out = await add(await makeTextPdf({ pages: 1, rotate: [90] }), [text('Hello editor')]);
    expect((await extractText(out))[0]).toContain('Hello editor');
    expect(await count(out, [40, 40, 160, 62], isBlue)).toBeGreaterThan(200);
    expect(await count(out, [40, 64, 160, 90], isBlue)).toBe(0);
  });

  it('can be written in any script that the fonts have', async () => {
    const out = await add(await makeTextPdf({ pages: 1 }), [text('Привет, Ελλάδα, Žluťoučký €5')]);
    expect((await extractText(out))[0]).toContain('Привет, Ελλάδα, Žluťoučký €5');
  });

  it('wraps at its width and is aligned within it', async () => {
    const left = await open(await add(await makeTextPdf({ pages: 1 }), [text('one two three four', { width: 80, y: 300 })]));
    const lines = left.infos.flatMap((block) => block.lines.map((line) => ({ text: plain(block.chars.slice(line.from, line.to)).trim(), s0: line.s0, s1: line.s1, t: line.t }))).filter((line) => /one|two|three|four/.test(line.text));
    expect(lines.map((line) => line.text)).toEqual(['one two', 'three', 'four']);
    expect(lines[0]!.t - lines[1]!.t).toBeCloseTo(24, 1);
    const right = await open(await add(await makeTextPdf({ pages: 1 }), [text('one two three four', { width: 80, y: 300, align: 'right' })]));
    const ends = right.infos.flatMap((block) => block.lines).filter((line) => Math.abs(line.s1 - 120) < 0.5);
    expect(ends).toHaveLength(3);
  });

  it('centres lines on the longest one when it has no width', async () => {
    const { content } = await open(await add(await makeTextPdf({ pages: 1 }), [text('a long line\nhi', { align: 'center' })]));
    const own = content.shows.filter((show) => show.state.font!.font.family === 'Arimo').flatMap((show) => show.glyphs);
    const find = (letter: string): number => own.find((glyph) => glyph.text === letter)!.x;
    expect(find('a')).toBeCloseTo(40, 1);
    expect(find('h')).toBeGreaterThan(70);
  });

  it('can mix styles, be underlined and be see-through', async () => {
    const styles = [look(), look({ font: 'tinos-bolditalic', size: 30, color: '#ff0000', underline: { offset: -3, thickness: 2, color: '#ff0000' } })];
    const out = await add(await makeTextPdf({ pages: 1 }), [text('', { chars: [...chars('small '), ...chars('BIG', 1)], styles, opacity: 0.5 })]);
    const { content } = await open(out);
    const shows = content.shows.filter((show) => show.state.fillAlpha === 0.5);
    expect(shows.map((show) => [show.state.font!.font.family, show.size, show.state.fill.css])).toEqual([['Arimo', 20, '#0000ff'], ['Tinos', 30, '#ff0000']]);
    expect(content.rules.filter((rule) => rule.css === '#ff0000').map((rule) => Math.round(rule.box[3] - rule.box[1]))).toEqual([2]);
  });

  it('is on top of what was added before it, and below what came after', async () => {
    const rect: EditorObject = { id: 'r', page: 0, type: 'rect', x: 30, y: 30, w: 200, h: 60, stroke: null, strokeWidth: 0, fill: '#ffffff', opacity: 1 };
    const page = await makeTextPdf({ pages: 1 });
    expect(await count(await add(page, [rect, text('Visible')]), [40, 40, 120, 64], isBlue)).toBeGreaterThan(100);
    expect(await count(await add(page, [text('Hidden'), rect]), [40, 40, 120, 64], isBlue)).toBe(0);
  });
});

describe('added shapes and pictures', () => {
  it('are drawn as they look in the editor', async () => {
    const out = await add(await makeTextPdf({ pages: 1, rotate: [90] }), [
      { id: 'r', page: 0, type: 'rect', x: 300, y: 300, w: 100, h: 50, stroke: null, strokeWidth: 0, fill: '#00ff00', opacity: 1 },
      { id: 'h', page: 0, type: 'highlight', areas: [{ x: 40, y: 200, w: 100, h: 20 }], color: '#ffff00', opacity: 0.5 },
      { id: 'd', page: 0, type: 'draw', points: [10, 500, 50, 520, 90, 500], color: '#000000', width: 2, opacity: 1 },
      { id: 'a', page: 0, type: 'arrow', x1: 100, y1: 450, x2: 200, y2: 450, color: '#000000', width: 2, opacity: 1 },
      { id: 's', page: 0, type: 'signature', x: 400, y: 450, w: 100, h: 40, strokes: [[0, 0.5, 0.5, 0.2, 1, 0.8]], color: '#000000', strokeRatio: 0.05, opacity: 1 },
    ]);
    const [r, g, b] = (await renderPage(out, 1)).pixel(350, 325);
    expect([r < 60, g > 200, b < 80]).toEqual([true, true, true]);
    const isDark = (red: number): boolean => red < 90;
    expect(await count(out, [100, 448, 200, 452], isDark)).toBeGreaterThan(100);
    expect(await count(out, [400, 450, 500, 490], isDark)).toBeGreaterThan(50);
  });

  it('embeds pictures once, however often they are used', async () => {
    const png = makePng(20, 20, (ctx) => {
      ctx.fillStyle = '#ff00ff';
      ctx.fillRect(0, 0, 20, 20);
    });
    const image = (id: string, x: number): EditorObject => ({ id, page: 0, type: 'image', x, y: 100, w: 80, h: 80, assetId: 'a1', opacity: 1 });
    const out = await add(await makeTextPdf({ pages: 1 }), [image('i', 100), image('j', 300)], { a1: { kind: 'png', bytes: png, width: 20, height: 20 } });
    for (const x of [140, 340]) {
      const [r, g, b] = (await renderPage(out, 1)).pixel(x, 140);
      expect([r > 200, g < 60, b > 200]).toEqual([true, true, true]);
    }
    const doc = await PDFDocument.load(out);
    expect(doc.context.enumerateIndirectObjects().filter(([, object]) => String((object as { dict?: { get(key: PDFName): unknown } }).dict?.get(PDFName.of('Subtype'))) === '/Image')).toHaveLength(1);
  });

  it('builds smooth SVG paths', () => {
    expect(pointsToSvgPath([])).toBe('');
    expect(pointsToSvgPath([1, 2, 3, 4])).toBe('M 1 2 L 3 4');
    expect(pointsToSvgPath([0, 0, 10, 10, 20, 0])).toContain('Q');
  });
});

describe('marks, highlights and links', () => {
  const red = (r: number, g: number, b: number): boolean => r > 180 && g < 90 && b < 90;
  const mark = (kind: 'check' | 'cross' | 'dot'): EditorObject => ({ id: kind, page: 0, type: 'mark', mark: kind, x: 300, y: 40, w: 20, h: 20, color: '#dd0000', opacity: 1 });

  it('draws a check mark, a cross and a dot inside their box', async () => {
    const page = await makeTextPdf({ pages: 1 });
    const pixels = async (kind: 'check' | 'cross' | 'dot'): Promise<{ inside: number; middle: number; outside: number }> => {
      const out = await add(page, [mark(kind)]);
      return { inside: await count(out, [299, 39, 321, 61], red), middle: await count(out, [309, 49, 311, 51], red), outside: await count(out, [290, 30, 298, 70], red) };
    };
    const [check, cross, dot] = [await pixels('check'), await pixels('cross'), await pixels('dot')];
    expect([check.outside, cross.outside, dot.outside]).toEqual([0, 0, 0]);
    expect(check.inside).toBeGreaterThan(60);
    expect(check.middle).toBe(0);
    expect(cross.middle).toBeGreaterThan(10);
    expect(dot.inside).toBeGreaterThan(cross.inside);
  });

  it('highlights every line of a passage and keeps the text readable', async () => {
    const page = await makeTextPdf({ pages: 1 });
    const yellow = (r: number, g: number, b: number): boolean => r > 240 && g > 220 && b < 190;
    const out = await add(page, [{ id: 'h', page: 0, type: 'highlight', areas: [{ x: 60, y: 40, w: 100, h: 14 }, { x: 60, y: 60, w: 50, h: 14 }], color: '#fde047', opacity: 0.6 }]);
    expect(await count(out, [60, 40, 160, 54], yellow)).toBeGreaterThan(4000);
    expect(await count(out, [60, 60, 110, 74], yellow)).toBeGreaterThan(2000);
    expect(await count(out, [115, 60, 160, 74], yellow)).toBe(0);
  });

  it('underlines and strikes out lines of text', async () => {
    const page = await makeTextPdf({ pages: 1 });
    const line = (kind: 'underline' | 'strike'): EditorObject => ({ id: kind, page: 0, type: 'highlight', line: kind, areas: [{ x: 300, y: 40, w: 100, h: 20 }], color: '#dd0000', opacity: 1 });
    const rows = async (kind: 'underline' | 'strike'): Promise<number[]> => {
      const out = await add(page, [line(kind)]);
      const found: number[] = [];
      for (let y = 38; y < 64; y += 1) if ((await count(out, [340, y, 341, y + 1], red)) > 0) found.push(y);
      return found;
    };
    expect(await rows('underline')).toEqual([58]);
    expect(await rows('strike')).toEqual([50, 51]);
  });

  it('covers what is below a whiteout', async () => {
    const out = await add(await makeTextPdf({ pages: 1 }), [text('Hidden'), { id: 'w', page: 0, type: 'whiteout', x: 30, y: 30, w: 200, h: 60, color: '#fffff0', opacity: 1 }]);
    expect(await count(out, [40, 40, 120, 64], isBlue)).toBe(0);
    expect((await renderPage(out)).pixel(100, 60)).toEqual([255, 255, 240]);
  });

  it('makes links that can be clicked, also on rotated pages', async () => {
    const link: EditorObject = { id: 'l', page: 0, type: 'link', x: 50, y: 60, w: 100, h: 20, url: 'https://example.org/a?b=c d', opacity: 1 };
    const [annotation] = await linksOf(await add(await makeTextPdf({ pages: 1 }), [link]));
    expect(annotation).toEqual({ url: 'https://example.org/a?b=c%20d', box: [50, 60, 150, 80] });
    const [turned] = await linksOf(await add(await makeTextPdf({ pages: 1, rotate: [90] }), [link]));
    expect(turned!.box).toEqual([50, 60, 150, 80]);
  });

  it('leaves out links without a usable address', async () => {
    const link = (url: string): EditorObject => ({ id: url, page: 0, type: 'link', x: 50, y: 60, w: 100, h: 20, url, opacity: 1 });
    expect(await linksOf(await add(await makeTextPdf({ pages: 1 }), [link(''), link('javascript:alert(1)'), link('mailto:me@example.org')]))).toMatchObject([{ url: 'mailto:me@example.org' }]);
  });
});

/** Links of the first page and where they are on the displayed page. */
async function linksOf(bytes: Uint8Array): Promise<{ url: string; box: number[] }[]> {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  const found = ((await page.getAnnotations()) as { subtype: string; url: string; rect: number[] }[]).filter(({ subtype }) => subtype === 'Link').map(({ url, rect }) => {
    const [x0, y0] = viewport.convertToViewportPoint(rect[0]!, rect[1]!) as [number, number];
    const [x1, y1] = viewport.convertToViewportPoint(rect[2]!, rect[3]!) as [number, number];
    return { url, box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map((v) => Math.round(v * 100) / 100) };
  });
  await doc.loadingTask.destroy();
  return found;
}

describe('changes of what was there', () => {
  const photo = (c: PDFContext): Record<string, unknown> => ({
    XObject: { Im1: c.register(c.stream(new Uint8Array(6), { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) },
  });

  it('are saved together with what was added', async () => {
    const doc = await pageWith('BT /F1 12 Tf 50 700 Td (Price: 10 euro) Tj ET q 200 0 0 100 50 60 cm /Im1 Do Q', { resources: photo });
    const { infos: [block], content } = await openPage(doc);
    const out = await exportEdits(source(await doc.save()), {
      pages: {
        0: {
          blocks: [{ id: block!.id, edit: replace(original(block!), '10', '99') }],
          images: [{ id: `i${content.images[0]!.order}`, replacement: { picture: 'new', fit: [1, 0, 0, 1, 0, 0] } }],
        },
      },
      objects: [text('Paid', { y: 300 })],
      assets: { new: { kind: 'png', bytes: PNG_1X1, width: 1, height: 1 } },
    }, files);
    const after = await open(out);
    expect(texts(after)).toEqual(expect.arrayContaining(['Price: 99 euro', 'Paid']));
    expect(after.content.images.map((image) => [image.pixelWidth, image.matrix])).toEqual([[1, [200, 0, 0, 100, 50, 60]]]);
  });

  it('can replace a picture by a photo', async () => {
    const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q', { resources: photo });
    const { content } = await openPage(doc);
    const out = await exportEdits(source(await doc.save()), {
      pages: { 0: { images: [{ id: `i${content.images[0]!.order}`, replacement: { picture: 'new', fit: [1, 0, 0, 1, 0, 0] } }] } },
      objects: [],
      assets: { new: { kind: 'jpeg', bytes: makeJpeg(30, 20), width: 30, height: 20 } },
    }, files);
    expect((await open(out)).content.images[0]!.pixelWidth).toBe(30);
  });

  it('says which picture is missing instead of leaving it out', async () => {
    await expect(add(await makeTextPdf({ pages: 1 }), [{ id: 'i', page: 0, type: 'image', x: 0, y: 0, w: 10, h: 10, assetId: 'gone', opacity: 1 }])).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('the structure for reading aloud', () => {
  const string = (text: string): PDFString => PDFString.of(text);

  /** Gives a document elements: `build` gets a function that makes one and returns the list for the marks 0, 1, 2 … */
  function tag(doc: PDFDocument, build: (element: (type: string, parent: PDFRef, entries?: Record<string, unknown>) => PDFRef, root: PDFRef) => PDFRef[]): PDFDocument {
    const { context } = doc;
    const literal = (value: Record<string, unknown>): PDFObject => context.obj(value as Parameters<typeof context.obj>[0]) as PDFObject;
    const root = context.nextRef();
    const marks = build((type, parent, entries = {}) => context.register(literal({ Type: 'StructElem', S: type, P: parent, ...entries })), root);
    const leaf = context.register(literal({ Limits: [7, 7], Nums: [7, marks] }));
    context.assign(root, literal({ Type: 'StructTreeRoot', ParentTree: { Kids: [context.register(literal({ Limits: [0, 7], Kids: [leaf] }))] } }));
    doc.catalog.set(PDFName.of('StructTreeRoot'), root);
    return doc;
  }
  /** What the elements say themselves. */
  const said = async (bytes: Uint8Array): Promise<string[]> =>
    (await PDFDocument.load(bytes, { updateMetadata: false })).context.enumerateIndirectObjects().flatMap(([, object]) =>
      object instanceof PDFDict && object.has(PDFName.of('S')) ? object.entries().flatMap(([key, value]) => (value instanceof PDFString ? [`${key.decodeText()}: ${value.decodeText()}`] : [])) : [],
    );

  /** Writes "Public" where "Secret" stood. */
  async function publish(doc: PDFDocument): Promise<Uint8Array> {
    const bytes = await doc.save();
    const block = (await open(bytes)).infos.find(({ chars }) => plain(chars).includes('Secret'))!;
    const out = await exportEdits(source(bytes), { objects: [], assets: {}, pages: { 0: { blocks: [{ id: block.id, edit: replace(original(block), 'Secret', 'Public') }], images: [] } } }, files);
    expect((await extractText(out))[0]).toContain('Public price');
    return out;
  }

  it('does not keep the replaced text', async () => {
    const content = '/Span <</MCID 0>> BDC BT /F1 10 Tf 50 700 Td (Secret price) Tj ET EMC /P <</MCID 1>> BDC BT /F1 10 Tf 50 600 Td (Other words) Tj ET EMC';
    const doc = tag(await pageWith(content, { extra: { StructParents: 7 } }), (element, root) => {
      const section = element('Sect', root, { ActualText: string('Secret price, other words'), T: string('Prices') });
      const paragraph = element('P', section, { E: string('Secret'), Alt: string('Secret') });
      return [element('Span', paragraph, { ActualText: string('Secret price') }), element('P', section, { ActualText: string('Other words') })];
    });
    expect(await said(await publish(doc))).toEqual(['T: Prices', 'ActualText: Other words']);
  });

  it('keeps the description of a picture with changed lettering', async () => {
    const doc = tag(await pageWith('/P <</MCID 0>> BDC BT /F1 10 Tf 50 700 Td (Secret price) Tj ET EMC', { extra: { StructParents: 7 } }), (element, root) => [
      element('P', element('Figure', root, { Alt: string('A chart') }), { Alt: string('Secret price') }),
    ]);
    expect(await said(await publish(doc))).toEqual(['Alt: A chart']);
  });

  it('is found for text in forms, too', async () => {
    const doc = tag(
      await rawPdf((c) => {
        const form = c.register(
          c.flateStream(latin1('/P <</MCID 0>> BDC BT /F1 10 Tf 50 700 Td (Secret price) Tj ET EMC'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], StructParents: 7, Resources: { Font: { F1: helvetica(c) } } }),
        );
        return [{ content: '/Fm Do', resources: { XObject: { Fm: form } } }];
      }),
      (element, root) => [element('P', root, { ActualText: string('Secret price') })],
    );
    expect(await said(await publish(doc))).toEqual([]);
  });

  it('may be damaged', async () => {
    const doc = await pageWith('/P <</MCID 0>> BDC BT /F1 10 Tf 50 700 Td (Secret price) Tj ET EMC', { extra: { StructParents: 7 } });
    const { context } = doc;
    const loop = context.nextRef();
    const element = context.register(context.obj({ Type: 'StructElem', S: 'P', P: loop, ActualText: string('Secret price') }));
    context.assign(loop, context.obj({ Type: 'StructElem', S: 'Sect', P: element, Kids: [loop], Nums: [7, [element], 8] }));
    doc.catalog.set(PDFName.of('StructTreeRoot'), context.register(context.obj({ ParentTree: loop })));
    expect(await said(await publish(doc))).toEqual([]);
  });
});

describe('answers in forms', () => {
  it('are saved together with other changes', async () => {
    const doc = await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', Rect: [50, 700, 250, 722] })], [widget({ T: string('town'), FT: 'Tx', Rect: [50, 700, 250, 722], V: string('Dhaka') })]]);
    const out = await exportEdits(source(await doc.save()), { objects: [text('Added')], assets: {}, pages: { 0: { fields: { name: ['Žofie 5 €'] } } } }, files);
    const saved = await PDFDocument.load(out, { updateMetadata: false });
    const form = saved.getForm();
    expect([form.getTextField('name').getText(), form.getTextField('town').getText()]).toEqual(['Žofie 5 €', 'Dhaka']);
    expect(widgetsOf(saved)[0]!.lookup(PDFName.of('AP'), PDFDict).lookup(PDFName.of('N'))).toBeDefined();
    expect((await extractText(out))[0]).toContain('Added');
  });
});
