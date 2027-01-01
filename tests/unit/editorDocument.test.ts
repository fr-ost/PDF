/** The document that is open in the editor: what is read from it and when, and how it looks with changes. */
import { PDFString, type PDFDocument } from '@cantoo/pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { changesOf } from '@/features/editor/edits';
import type { PDFPageProxy } from '@/pdf/renderers/pdfjs';
import type { PageChanges } from '@/pdf/text/model';
import { original, plain, replace } from '../helpers/editing';
import { inProcess, openForEditing } from '../helpers/openDocument';
import { PNG_1X1 } from '../helpers/pictures';
import { helvetica, rawPdf } from '../helpers/rawPdf';

const save = async (doc: PDFDocument): Promise<Uint8Array> => doc.save({ useObjectStreams: false });
const textOf = async (page: PDFPageProxy): Promise<string> => (await page.getTextContent()).items.map((item) => ('str' in item ? item.str : '')).join('');

/** An upright page and one that is turned and cropped and counts in units of two points. */
const twoPages = async (): Promise<Uint8Array> =>
  save(await rawPdf((c) => {
    const resources = { Font: { F1: helvetica(c) } };
    return [
      { content: 'BT /F1 12 Tf 50 700 Td (First page) Tj ET', resources },
      { content: 'BT /F1 12 Tf 60 200 Td (Second page) Tj ET', resources, rotate: 90, mediaBox: [0, 0, 400, 300], extra: { CropBox: [50, 50, 350, 250], UserUnit: 2 } },
    ];
  }));

describe('an open document', () => {
  it('reads a page when it is needed, and only once', async () => {
    const engines = inProcess();
    const document = await openForEditing(await twoPages(), engines);
    const listener = vi.fn();
    document.subscribe(listener);
    expect(document.pageCount).toBe(2);
    expect(document.page(0)).toBeUndefined();
    const [a, b] = await Promise.all([document.read(0), document.read(0)]);
    expect(a).toBe(b);
    expect(document.page(0)).toBe(a);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(plain(a.text.blocks[0]!.chars)).toBe('First page');
    expect(a.fonts.measure(a.text.blocks[0]!.styles[0]!.font, 'F')).toBeCloseTo(0.611);
    expect(engines.calls.filter(({ method }) => method === 'editPage')).toHaveLength(1);
    // The fonts of the extension are there from the beginning.
    expect(document.book.get('arimo-regular')?.bundled).toBe(true);
  });

  it('measures pages in their own units, the way they are shown', async () => {
    const document = await openForEditing(await twoPages());
    const { width, height, toView } = await document.read(1);
    expect([width, height]).toEqual([200, 300]);
    expect(document.sizes[1]).toEqual({ width: 200, height: 300 });
    // The text runs downwards on the turned page.
    expect(toView[0] * 60 + toView[2] * 200 + toView[4]).toBeCloseTo(150);
    expect(toView[1] * 60 + toView[3] * 200 + toView[5]).toBeCloseTo(10);
  });

  it('shows a page as it is, and with changes', async () => {
    const document = await openForEditing(await twoPages());
    const { text: { blocks } } = await document.read(1);
    const before = await document.exact(1, {});
    expect(await textOf(before.page)).toBe('Second page');
    const changes = { blocks: [{ id: blocks[0]!.id, edit: replace(original(blocks[0]!), 'Second', 'Last') }] };
    const after = await document.exact(1, changes);
    expect(await textOf(after.page)).toBe('Last page');
    expect(after.page.getViewport({ scale: 1 }).viewBox).toEqual(before.page.getViewport({ scale: 1 }).viewBox);
    after.close();
    before.close();
    // Closing what was shown does not close the document.
    expect(await textOf((await document.exact(1, {})).page)).toBe('Second page');
  });

  it('knows what lies above a page, also when its text has moved', async () => {
    const link = { Subtype: 'Link', Rect: [50, 697, 110, 709], A: { S: 'URI', URI: PDFString.of('https://example.com') } };
    const document = await openForEditing(await save(await rawPdf((c) => [
      { content: 'BT /F1 12 Tf 50 700 Td (First page) Tj ET', resources: { Font: { F1: helvetica(c) } }, extra: { Annots: [link] } },
    ])));
    const { text: { blocks, notes } } = await document.read(0);
    expect(notes).toMatchObject([{ kind: 'link', url: 'https://example.com', box: { x: 50, y: 83 } }]);
    expect((await document.exact(0, {})).notes).toEqual(notes);
    const moved = await document.exact(0, { blocks: [{ id: blocks[0]!.id, dx: 30 }] });
    expect(moved.notes).toMatchObject([{ id: notes[0]!.id, box: { x: 80, y: 83 } }]);
    expect((await document.exact(0, { notes: [{ id: notes[0]!.id, deleted: true }] })).notes).toEqual([]);
  });

  it('sends every picture once', async () => {
    let failures = 1;
    const engines = inProcess(({ method }) => method === 'editPreview' && failures-- > 0);
    const document = await openForEditing(await save(await rawPdf((c) => [{ content: 'q 100 0 0 100 50 600 cm /Im1 Do Q', resources: { XObject: { Im1: c.register(c.stream(new Uint8Array(3), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) } } }])), engines);
    const { text: { images } } = await document.read(0);
    document.addPicture('p1', { kind: 'png', bytes: PNG_1X1.slice(), width: 1, height: 1, url: '' });
    const changes: PageChanges = { images: [{ id: images[0]!.id, replacement: { picture: 'p1', fit: [1, 0, 0, 1, 0, 0] } }] };
    await expect(document.exact(0, changes)).rejects.toThrow('The worker failed.');
    for (let i = 0; i < 2; i++) (await document.exact(0, changes)).close();
    const sent = engines.calls.filter(({ method }) => method === 'editPreview').map(({ args }) => Object.keys((args as { pictures?: object }).pictures ?? {}));
    // The first one never arrived.
    expect(sent).toEqual([['p1'], ['p1'], []]);
    // What was sent is a copy, because saving needs the picture as well.
    expect(document.pictures.get('p1')!.bytes).toEqual(PNG_1X1);
  });

  it('still shows a page whose text cannot be read', async () => {
    let isBroken = true;
    const document = await openForEditing(await twoPages(), inProcess(({ method }) => method === 'editPage' && isBroken));
    const model = await document.read(0);
    expect(model.isUnreadable).toBe(true);
    expect(model.text.blocks).toEqual([]);
    expect([model.width, model.height]).toEqual([612, 792]);
    isBroken = false;
    expect((await document.read(1)).isUnreadable).toBeUndefined();
  });

  it('closes what it has opened, also when the file cannot be edited', async () => {
    const engines = inProcess();
    const document = await openForEditing(await twoPages(), engines);
    document.close();
    expect(engines.isClosed()).toBe(true);
    const broken = inProcess(({ method }) => method === 'editFaces');
    await expect(openForEditing(await twoPages(), broken)).rejects.toThrow();
    expect(broken.isClosed()).toBe(true);
  });

  it('hides nothing that was not changed', async () => {
    const document = await openForEditing(await twoPages());
    await document.read(0);
    expect(await textOf((await document.exact(0, changesOf(undefined))).page)).toBe('First page');
  });
});
