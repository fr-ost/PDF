/** The editing session: what the editor on the page asks the worker for while a document is open. */
import { PDFDocument, PDFName, type PDFContext } from '@cantoo/pdf-lib';
import { OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { FontBook } from '@/pdf/text/metrics';
import type { BlockInfo, PageText } from '@/pdf/text/model';
import { reflow } from '@/pdf/text/reflow';
import { EditSession } from '@/pdf/text/session';
import { openPage, original, pageWith, plain, replace, restyle, texts } from '../helpers/editing';
import { openWithPdfjs } from '../helpers/pdfjs';
import { drawnFont, helvetica, rawPdf, subsetFont } from '../helpers/rawPdf';
import { loadCMap, loadFontFile } from '../helpers/textEngine';
import { PNG_1X1 } from '../helpers/pictures';

const open = async (doc: PDFDocument): Promise<EditSession> =>
  EditSession.open({ bytes: await doc.save({ useObjectStreams: false }), name: 'test.pdf' }, { loadCMap, loadFontFile });
const read = async (bytes: Uint8Array): Promise<Awaited<ReturnType<typeof openPage>>> => openPage(await PDFDocument.load(bytes, { updateMetadata: false }));
const blockWith = (page: PageText, text: string): BlockInfo => page.blocks.find((block) => plain(block.chars).includes(text))!;

const twoPages = (): Promise<PDFDocument> =>
  rawPdf((c) => {
    const resources = { Font: { F1: helvetica(c) } };
    return [
      { content: 'BT /F1 12 Tf 50 700 Td (First page) Tj ET', resources },
      { content: 'BT /F1 12 Tf 50 700 Td (Second page) Tj ET', resources, rotate: 90, mediaBox: [0, 0, 400, 300] },
    ];
  });

describe('an editing session', () => {
  it('knows the size of every page as it is shown', async () => {
    const session = await open(await twoPages());
    expect(session.pages).toEqual([{ width: 612, height: 792 }, { width: 300, height: 400 }]);
  });

  it('describes pages, and every font once', async () => {
    const session = await open(await twoPages());
    const first = await session.page(0);
    expect(first.box).toEqual([0, 0, 612, 792]);
    expect(first.blocks.map((block) => plain(block.chars))).toEqual(['First page']);
    expect(first.isScan).toBe(false);
    const [font] = first.fonts;
    expect(first.newFonts.find((info) => info.id === font)).toMatchObject({ family: 'Helvetica', bold: false, italic: false, substitute: 'arimo-regular', isClose: true });
    // Everything a missing letter may be taken from comes along.
    expect(first.newFonts.map((info) => info.id)).toEqual(expect.arrayContaining(['arimo-regular', 'tinos-regular']));
    const second = await session.page(1);
    expect(second.fonts).toEqual([font]);
    expect(second.newFonts).toEqual([]);
  });

  it('shows a changed page as a document of its own', async () => {
    const session = await open(await twoPages());
    const block = blockWith(await session.page(1), 'Second');
    const bytes = await session.preview(1, { blocks: [{ id: block.id, edit: replace(original(block), 'Second', 'Žluťoučký') }] });
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    expect(doc.getPage(0).getSize()).toEqual({ width: 400, height: 300 });
    expect(texts(await read(bytes))).toEqual(['Žluťoučký page']);
  });

  it('keeps the document itself as it is', async () => {
    const session = await open(await twoPages());
    const page = await session.page(0);
    const [block] = page.blocks;
    const size = session.objectCount;
    await session.preview(0, { blocks: [{ id: block!.id, deleted: true }] });
    await session.preview(0, { blocks: [{ id: block!.id, edit: replace(original(block!), 'First', 'Ελληνικά') }] });
    expect(session.objectCount).toBe(size);
    expect(texts(await read(await session.preview(0, {})))).toEqual(['First page']);
    expect((await session.page(0)).blocks).toEqual(page.blocks);
  });

  it('answers one question after the other', async () => {
    const session = await open(await twoPages());
    const [first, second] = [blockWith(await session.page(0), 'First'), blockWith(await session.page(1), 'Second')];
    const results = await Promise.all([
      session.preview(0, { blocks: [{ id: first.id, edit: replace(original(first), 'First', 'One') }] }),
      session.preview(1, { blocks: [{ id: second.id, edit: replace(original(second), 'Second', 'Two') }] }),
      session.preview(0, {}),
    ]);
    expect(await Promise.all(results.map(async (bytes) => texts(await read(bytes))))).toEqual([['One page'], ['Two page'], ['First page']]);
  });

  it('puts new pictures in the place of old ones', async () => {
    const photo = (c: PDFContext): Record<string, unknown> => ({
      XObject: { Im1: c.register(c.stream(new Uint8Array(6), { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) },
    });
    const session = await open(await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q', { resources: photo }));
    const { images: [image] } = await session.page(0);
    const change = { images: [{ id: image!.id, replacement: { picture: 'new', fit: [0.5, 0, 0, 1, 0.25, 0] as [number, number, number, number, number, number] } }] };
    const pictures = { new: { kind: 'png' as const, bytes: PNG_1X1 } };
    const size = session.objectCount;
    const { content } = await read(await session.preview(0, change, pictures));
    expect(content.images.map((i) => i.matrix)).toEqual([[100, 0, 0, 100, 100, 60]]);
    expect(content.images[0]!.pixelWidth).toBe(1);
    // The picture is kept for the next preview, which does not need the file again.
    const withPicture = session.objectCount;
    expect(withPicture).toBeGreaterThan(size);
    expect((await read(await session.preview(0, change))).content.images[0]!.pixelWidth).toBe(1);
    expect(session.objectCount).toBe(withPicture);
  });

  it('knows a page that is only a picture of text', async () => {
    const scan = (c: PDFContext): Record<string, unknown> => ({
      XObject: { Im1: c.register(c.stream(new Uint8Array(3), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) },
    });
    const pages: [string, boolean][] = [
      ['q 612 0 0 792 0 0 cm /Im1 Do Q BT 3 Tr /F1 12 Tf 50 700 Td (Recognised text) Tj ET', true],
      ['q 600 0 0 780 6 6 cm /Im1 Do Q', true],
      ['q 612 0 0 792 0 0 cm /Im1 Do Q BT /F1 12 Tf 50 700 Td (A title on a full page photo) Tj ET', false],
      ['q 100 0 0 100 0 0 cm /Im1 Do Q', false],
    ];
    for (const [content, isScan] of pages) expect([content, (await (await open(await pageWith(content, { resources: scan }))).page(0)).isScan]).toEqual([content, isScan]);
  });

  it('keeps form fields, notes and hidden layers the way the page shows them', async () => {
    const doc = await rawPdf((c) => {
      const look = c.register(c.stream('0 0 1 rg 0 0 50 20 re f', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 50, 20] }));
      const layer = c.register(c.obj({ Type: 'OCG' }));
      (c.lookup(c.trailerInfo.Root) as unknown as { set(key: PDFName, value: unknown): void }).set(PDFName.of('OCProperties'), c.obj({ OCGs: [layer], D: { OFF: [layer] } }));
      const annotation = c.register(c.obj({ Type: 'Annot', Subtype: 'Stamp', Rect: [10, 10, 60, 30], AP: { N: look } }));
      return [{ content: 'BT /F1 12 Tf 50 700 Td (Text) Tj ET /OC /L BDC BT /F1 12 Tf 50 600 Td (Secret) Tj ET EMC', resources: { Font: { F1: helvetica(c) }, Properties: { L: layer } }, extra: { Annots: [annotation] } }];
    });
    const session = await open(doc);
    const [block] = (await session.page(0)).blocks;
    const result = await read(await session.preview(0, { blocks: [{ id: block!.id, dx: 10 }] }));
    expect(texts(result)).toEqual(['Text']);
    expect(result.doc.getPage(0).node.Annots()!.size()).toBe(1);
  });
});

describe('previews of forms', () => {
  it('show the answers every time, even those that the file leaves to the viewer to draw', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([300, 300]);
    const field = doc.getForm().createTextField('name');
    field.setText('Ada');
    field.addToPage(page, { x: 20, y: 200, width: 100, height: 20 });
    for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'));
    doc.getForm().acroForm.dict.set(PDFName.of('NeedAppearances'), doc.context.obj(true));
    const session = await EditSession.open({ bytes: await doc.save({ updateFieldAppearances: false }), name: 'form.pdf' }, { loadCMap, loadFontFile });
    for (let i = 0; i < 2; i++) {
      const preview = await PDFDocument.load(await session.preview(0, {}));
      const widget = preview.getPage(0).node.Annots()!.lookup(0) as unknown as { lookup(key: PDFName): { lookup(key: PDFName): unknown } | undefined };
      expect(widget.lookup(PDFName.of('AP'))?.lookup(PDFName.of('N'))).toBeDefined();
    }
  });
});

describe('fonts as the page knows them', () => {
  /** Lays text out like the page and compares it with what the engine writes. */
  async function agree(doc: PDFDocument, edit: (block: BlockInfo) => ReturnType<typeof original>, index = 0): Promise<{ page: PageText; fonts: ReturnType<FontBook['page']> }> {
    const session = await open(doc);
    const page = await session.page(0);
    const book = new FontBook();
    book.add(page.newFonts);
    book.add(await session.faces());
    const fonts = book.page(page.fonts);
    const block = page.blocks[index]!;
    const wanted = edit(block);
    const placement = reflow(block, wanted, fonts.measure, page.box);
    const after = await read(await session.preview(0, { blocks: [{ id: block.id, edit: wanted }] }));
    const drawn = after.infos.flatMap((info) => info.chars.filter((char) => char.text.trim()).map((char) => ({ text: char.text, s: char.s })));
    const expected = wanted.chars.flatMap((char, i) => (char.text.trim() ? [{ text: char.text, s: placement.s[i]! }] : []));
    expect(drawn.map((char) => char.text).join('')).toBe(expected.map((char) => char.text).join(''));
    drawn.forEach((char, i) => expect(Math.abs(char.s - expected[i]!.s)).toBeLessThan(0.02));
    return { page, fonts };
  }

  const subset = (letters: string, content: (encode: (text: string) => string) => string, options = {}): Promise<PDFDocument> =>
    rawPdf(async (c) => {
      const font = await subsetFont(c, letters, options);
      return [{ content: content(font.encode), resources: { Font: { F1: font.ref } } }];
    });

  it('take missing letters from the same font as the engine', async () => {
    const doc = await subset('Hello wrd', (encode) => `BT /F1 12 Tf 50 700 Td ${encode('Hello world')} Tj ET`);
    const { page, fonts } = await agree(doc, (block) => replace(original(block), 'world', 'wörld, Ωmega и Жук'));
    const [font] = page.fonts;
    expect(fonts.writer(font!, 'w')?.id).toBe(font);
    expect(fonts.writer(font!, 'ö')?.id).toBe('arimo-regular');
    expect(fonts.writer(font!, '漢')).toBeUndefined();
  });

  it('measure other styles, and spaces that must not break', async () => {
    await agree(await pageWith('BT /F1 12 Tf 50 700 Td (Plain and bold) Tj ET'), (block) => {
      const edit = replace(replace(original(block), 'and', 'and\u00a05\u00a0\u20ac'), 'bold', 'big\u00a0bold');
      return restyle(edit, 'big\u00a0bold', { font: 'caladea-bolditalic', size: 18, spacing: 0.5, stretch: 0.9 });
    });
  });

  it('can be shown in the browser, which knows them by other names', async () => {
    const doc = await rawPdf(async (c) => {
      const font = await subsetFont(c, 'Hello');
      const resources = { Font: { F1: font.ref, F2: helvetica(c), T: drawnFont(c, 'a', 10, { matrix: [0.1, 0, 0, 0.1, 0, 0] }) } };
      return [{ content: `BT /F2 12 Tf 50 700 Td (abc) Tj /F1 12 Tf 0 -20 Td ${font.encode('Hello')} Tj /T 12 Tf 0 -20 Td (a) Tj ET`, resources }];
    });
    const session = await open(doc);
    const { fonts } = await session.page(0);
    expect(fonts).toHaveLength(3);
    const { bytes, rows } = await session.fontSheet(fonts);
    // Browsers have no fonts whose letters are drawings.
    expect(rows.map(({ font }) => font)).toEqual(fonts.slice(0, 2));
    const pdf = await openWithPdfjs(bytes);
    const { fnArray, argsArray } = await (await pdf.getPage(1)).getOperatorList();
    const names = fnArray.flatMap((fn, i) => (fn === OPS.setFont ? [(argsArray[i] as [string])[0]] : []));
    expect(new Set(names).size).toBe(2);
    // Every row shows the letters that its font has, one glyph for each, so that the page learns how to draw them.
    const shown = fnArray.flatMap((fn, i) => (fn === OPS.showText ? [(argsArray[i] as [{ unicode: string }[]])[0].map(({ unicode }) => unicode)] : []));
    // A space that must not break is the same glyph as any other.
    expect(shown).toEqual(rows.map(({ texts }) => texts.map((text) => (text === '\u00a0' ? ' ' : text))));
    expect(shown[0]!.length).toBeGreaterThan(2);
  });

  it('do not learn letters later, so that the layout stays the same', async () => {
    const doc = await rawPdf(async (c) => {
      const font = await subsetFont(c, 'abc xyz', { toUnicode: true });
      return [
        { content: `BT /F1 12 Tf 50 700 Td ${font.encode('abc')} Tj ET`, resources: { Font: { F1: font.ref } } },
        { content: `BT /F1 12 Tf 50 700 Td ${font.encode('xyz')} Tj ET`, resources: { Font: { F1: font.ref } } },
      ];
    });
    const session = await open(doc);
    const [font] = (await session.page(0)).fonts;
    const before = (await session.usedCodes())[font!];
    await session.page(1);
    expect((await session.usedCodes())[font!]).toEqual(before);
  });
});
