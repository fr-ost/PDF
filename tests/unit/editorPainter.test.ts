/** The picture of a page while it is edited: at once what is typed or moved, a moment later the exact page. */
import { GlobalFonts, createCanvas, type Canvas } from '@napi-rs/canvas';
import type { PDFContext, PDFDocument } from '@cantoo/pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EMPTY_EDITS, withBlock, withImage, type Edits, type PageEdits } from '@/features/editor/edits';
import { LiveFonts } from '@/features/editor/liveFonts';
import type { OpenDocument } from '@/features/editor/openDocument';
import { PagePainter, type Live, type Painted, type View } from '@/features/editor/pagePainter';
import { cornersOf, moveMatrix } from '@/features/editor/pictures';
import { originalText, showBlock, type PageModel } from '@/features/editor/shownText';
import { restyle, typeInto } from '@/features/editor/typing';
import type { NoteInfo } from '@/pdf/notes/model';
import { BUNDLED_FACES } from '@/pdf/text/bundled';
import { pageWithNotes } from '../helpers/notes';
import { inProcess, openForEditing, type Call } from '../helpers/openDocument';
import { drawnFont, helvetica, rawPdf, type RawPage } from '../helpers/rawPdf';
import { acrobatBox } from '../helpers/textBoxes';

beforeAll(() => {
  for (const { id, file } of BUNDLED_FACES) GlobalFonts.registerFromPath(`public/fonts/${file}`, `Test ${id}`);
});

const SCALE = 2;

interface Setup {
  document: OpenDocument;
  model: PageModel;
  painter: PagePainter;
  /** What was painted, in order. */
  states: Painted[];
  /** The changes that the canvas shows. */
  shown: () => PageEdits | undefined;
  notes: () => readonly NoteInfo[];
  errors: unknown[];
  calls: Call[];
  /** Colour at a point of the displayed page. */
  at: (x: number, y: number) => number[];
  /** Number of dark pixels in an area of the page. */
  ink: (x0: number, y0: number, x1: number, y1: number) => number;
  canvas: Canvas;
}

async function setUp(pages: ((c: PDFContext) => RawPage[]) | PDFDocument, { pause = 30, fail }: { pause?: number; fail?: (call: Call) => boolean } = {}): Promise<Setup> {
  const engines = inProcess(fail);
  const doc = typeof pages === 'function' ? await rawPdf(pages) : pages;
  const document = await openForEditing(await doc.save({ useObjectStreams: false }), engines);
  const model = await document.read(0);
  const canvas = createCanvas(1, 1);
  const states: Painted[] = [];
  let latest: PageEdits | undefined;
  let notes: readonly NoteInfo[] = [];
  const errors: unknown[] = [];
  const fonts = new LiveFonts(engines, async (id) => `Test ${id}`);
  await fonts.load(['arimo-regular']);
  const painter = new PagePainter(document, 0, fonts, canvas as unknown as HTMLCanvasElement, {
    onPaint: (state, edits) => {
      states.push(state);
      latest = edits;
    },
    onNotes: (_, found) => (notes = found),
    onError: (error) => errors.push(error),
    makeCanvas: () => createCanvas(1, 1) as unknown as HTMLCanvasElement,
    pause,
  });
  const at = (x: number, y: number): number[] => [...canvas.getContext('2d').getImageData(Math.round(x * SCALE), Math.round(y * SCALE), 1, 1).data].slice(0, 3);
  const ink = (x0: number, y0: number, x1: number, y1: number): number => {
    const { data } = canvas.getContext('2d').getImageData(x0 * SCALE, y0 * SCALE, (x1 - x0) * SCALE, (y1 - y0) * SCALE);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 380) count++;
    return count;
  };
  return { document, model, painter, states, shown: () => latest, notes: () => notes, errors, calls: engines.calls, at, ink, canvas };
}

const until = (check: () => boolean): Promise<void> => vi.waitFor(() => { if (!check()) throw new Error('not yet'); }, { timeout: 5000, interval: 5 });
/** Goes on changing something until that is drawn at once. The page below it has to be there for that. */
const goLive = (painter: PagePainter, states: Painted[], view: View): Promise<void> => until(() => {
  painter.update({ ...view, edits: { ...view.edits! } });
  return states.at(-1) === 'live';
});
const textPage = (c: PDFContext): RawPage[] => [{ content: 'BT /F1 20 Tf 50 700 Td (Hello) Tj ET', resources: { Font: { F1: helvetica(c) } } }];
const photoPage = (c: PDFContext): RawPage[] => [{
  content: 'q 100 0 0 100 50 600 cm /Im1 Do Q',
  resources: { XObject: { Im1: c.register(c.stream(new Uint8Array([255, 0, 0]), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) } },
}];

/** What the editor passes on when `text` was typed at the end of the first text. */
function typed(model: PageModel, text: string): { edits: Edits; live: Live } {
  const [block] = model.text.blocks;
  const own = restyle(originalText(block!), 0, 100, () => ({ font: 'arimo-regular' }));
  const next = `Hello${text}`;
  const edits = withBlock(EMPTY_EDITS, 0, block!, { edit: typeInto(own, next, next.length).text });
  return { edits, live: { part: { block: block!.id }, shown: showBlock(model, block!, edits.pages[0]!.blocks[block!.id]) } };
}

describe('the picture of a page', () => {
  it('appears when all of it is there', async () => {
    const { painter, states, canvas, ink } = await setUp(textPage);
    painter.update({ edits: undefined, scale: SCALE });
    expect(states).toEqual([]);
    await until(() => states.includes('exact'));
    expect([canvas.width, canvas.height]).toEqual([612 * SCALE, 792 * SCALE]);
    expect(ink(50, 70, 110, 95)).toBeGreaterThan(200);
    expect(states).toEqual(['exact']);
    painter.close();
  });

  it('shows what is typed without waiting for the exact page', async () => {
    const { painter, states, model, ink, calls } = await setUp(textPage, { pause: 60_000 });
    const [block] = model.text.blocks;
    painter.update({ edits: undefined, scale: SCALE, live: { part: { block: block!.id }, shown: showBlock(model, block!) } });
    await until(() => states.includes('exact'));
    const beside = ink(100, 70, 400, 95);
    const { edits, live } = typed(model, ' and more');
    await goLive(painter, states, { edits: edits.pages[0], scale: SCALE, live });
    // Only the page without the text was needed for it.
    expect(calls.filter(({ method }) => method === 'editPreview')).toHaveLength(1);
    expect(ink(100, 70, 400, 95)).toBeGreaterThan(beside + 300);
    painter.close();
  });

  it('becomes the exact page when nothing has changed for a moment', async () => {
    const { painter, states, model, ink } = await setUp(textPage);
    const { edits, live } = typed(model, ' and more');
    await goLive(painter, states, { edits: edits.pages[0], scale: SCALE, live });
    const drawn = ink(100, 70, 400, 95);
    await until(() => states.at(-1) === 'exact');
    expect(Math.abs(ink(100, 70, 400, 95) - drawn)).toBeLessThan(0.25 * drawn);
    painter.close();
  });

  it('keeps the marking of a text while someone types in it', async () => {
    const { painter, states, model, at, calls } = await setUp((c) => [{ ...textPage(c)[0]!, extra: { Annots: [{ Type: 'Annot', Subtype: 'Highlight', Rect: [50, 695, 96, 715], QuadPoints: [50, 715, 96, 715, 50, 695, 96, 695], C: [1, 1, 0] }] } }]);
    const [block] = model.text.blocks;
    const show = (text: string): View => {
      const own = restyle(originalText(block!), 0, 100, () => ({ font: 'arimo-regular' }));
      const edits = withBlock(EMPTY_EDITS, 0, block!, { edit: typeInto(own, text, text.length - 2).text }).pages[0]!;
      return { edits, scale: SCALE, live: { part: { block: block!.id }, shown: showBlock(model, block!, edits.blocks[block!.id]) } };
    };
    // Below the letters, and where the text ends once it is longer.
    const isMarked = (x: number): boolean => at(x, 95)[2]! < 200;
    await goLive(painter, states, show('Hel1lo'));
    painter.update(show('Hel123lo'));
    expect([states.at(-1), isMarked(60), isMarked(120)]).toEqual(['live', true, false]);
    await until(() => states.at(-1) === 'exact');
    expect([isMarked(60), isMarked(120)]).toEqual([true, true]);
    // It is as long when the typing goes on.
    await until(() => {
      painter.update(show('Hel1234lo'));
      return states.at(-1) === 'live' && isMarked(120);
    });
    // A page for every pause, and one below it.
    await until(() => states.at(-1) === 'exact');
    await new Promise((resolve) => setTimeout(resolve, 200));
    const count = calls.filter(({ method }) => method === 'editPreview').length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls.filter(({ method }) => method === 'editPreview')).toHaveLength(count);
    painter.close();
  });

  describe('of a text box', () => {
    /** With a red frame around yellow paper, from 162 to 192 points below the top. */
    const framed = (): Promise<PDFDocument> => pageWithNotes((tools) => [acrobatBox(tools, [50, 600, 200, 630], { lines: ['Hello'], border: 2 })]);
    const PAPER = [255, 255, 204];
    const WHITE = [255, 255, 255];
    const show = (model: PageModel, text: string): View => {
      const block = model.text.blocks[1]!;
      const edits = withBlock(EMPTY_EDITS, 0, block, { edit: typeInto(restyle(originalText(block), 0, 100, () => ({ font: 'arimo-regular' })), text, text.length).text }).pages[0]!;
      return { edits, scale: SCALE, live: { part: { block: block.id }, shown: showBlock(model, block, edits.blocks[block.id]) } };
    };

    it('has the frame around all lines when the typing goes on', async () => {
      const { painter, states, model, at } = await setUp(await framed());
      await goLive(painter, states, show(model, 'Hello,'));
      painter.update(show(model, 'Hello,\nAnna\nand Ben'));
      expect([states.at(-1), at(180, 185), at(180, 200)]).toEqual(['live', PAPER, WHITE]);
      await until(() => states.at(-1) === 'exact');
      expect(at(180, 200)).toEqual(PAPER);
      await until(() => {
        painter.update(show(model, 'Hello,\nAnna\nand Ben.'));
        return states.at(-1) === 'live' && at(180, 200)[2] === PAPER[2];
      });
      painter.close();
    });

    it('has the frame without any letters until someone leaves it', async () => {
      const { painter, states, shown, notes, model, at, ink } = await setUp(await framed());
      const view = show(model, '');
      await goLive(painter, states, view);
      painter.update(view);
      await until(() => states.at(-1) === 'exact' && shown() === view.edits);
      expect([at(180, 185), ink(54, 166, 180, 188), notes().length]).toEqual([PAPER, 0, 1]);
      // Nothing else has changed when the caret is gone.
      painter.update({ edits: view.edits, scale: SCALE });
      await until(() => at(180, 185)[2] === 255);
      expect(notes()).toEqual([]);
      painter.close();
    });
  });

  it('tells where the notes are now', async () => {
    const { painter, notes, model } = await setUp((c) => [{ ...textPage(c)[0]!, extra: { Annots: [{ Type: 'Annot', Subtype: 'Link', Rect: [50, 695, 96, 715] }] } }]);
    painter.update({ edits: undefined, scale: SCALE });
    await until(() => notes().length > 0);
    expect(notes()).toEqual(model.text.notes);
    const { pages } = withBlock(EMPTY_EDITS, 0, model.text.blocks[0]!, { dx: 30, dy: 0 });
    painter.update({ edits: pages[0], scale: SCALE });
    await until(() => notes()[0]!.box.x === 80);
    painter.close();
  });

  it('makes no exact page as long as someone goes on typing', async () => {
    const { painter, states, model, calls } = await setUp(textPage, { pause: 400 });
    await goLive(painter, states, { edits: typed(model, '!').edits.pages[0], scale: SCALE, live: typed(model, '!').live });
    const count = (): number => calls.filter(({ method }) => method === 'editPreview').length;
    const before = count();
    for (const text of [' a', ' ab', ' abc', ' abcd', ' abcde']) {
      const { edits, live } = typed(model, text);
      painter.update({ edits: edits.pages[0], scale: SCALE, live });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(count()).toBe(before);
    await until(() => states.at(-1) === 'exact');
    expect(count()).toBe(before + 1);
    painter.close();
  });

  it('wipes away what is not there any more', async () => {
    const { painter, states, model, ink } = await setUp(textPage);
    const show = (text: string): Promise<void> => goLive(painter, states, { edits: typed(model, text).edits.pages[0], scale: SCALE, live: typed(model, text).live });
    await show(' and much more');
    expect(ink(180, 70, 400, 95)).toBeGreaterThan(50);
    await show('');
    expect(ink(110, 70, 400, 95)).toBe(0);
    painter.close();
  });

  it('moves a picture along with the pointer', async () => {
    const { painter, states, model, at } = await setUp(photoPage);
    const [image] = model.text.images;
    painter.update({ edits: undefined, scale: SCALE, live: { part: { image: image!.id }, corners: cornersOf(image!, model.toView) } });
    await until(() => states.includes('exact'));
    expect(at(100, 142)).toEqual([255, 0, 0]);
    const matrix = moveMatrix(image!.matrix, model.toView, 200, 50);
    const edits = withImage(EMPTY_EDITS, 0, image!.id, { matrix });
    await goLive(painter, states, { edits: edits.pages[0], scale: SCALE, live: { part: { image: image!.id }, corners: cornersOf(image!, model.toView, matrix) } });
    expect([at(100, 142), at(300, 192), at(345, 100)]).toEqual([[255, 255, 255], [255, 0, 0], [255, 255, 255]]);
    await until(() => states.at(-1) === 'exact');
    expect([at(100, 142), at(300, 192)]).toEqual([[255, 255, 255], [255, 0, 0]]);
    painter.close();
  });

  it('shows letters that the browser cannot draw as soon as the page is ready, one page at a time', async () => {
    let [running, most] = [0, 0];
    // The first page takes until everything has been typed.
    let finish!: () => void;
    const typedAll = new Promise<void>((resolve) => (finish = resolve));
    const { painter, states, model, calls, document } = await setUp((c) => [{
      content: 'BT /T 20 Tf 50 700 Td (abab) Tj ET', resources: { Font: { T: drawnFont(c, 'ab', 10, { matrix: [0.1, 0, 0, 0.1, 0, 0] }) } },
    }]);
    const { run } = document.engines.worker;
    document.engines.worker.run = (async (...args: Parameters<typeof run>) => {
      if (args[0] !== 'editPreview') return run(...args);
      most = Math.max(most, ++running);
      await typedAll;
      return (run(...args) as Promise<unknown>).finally(() => running--);
    }) as typeof run;
    const [block] = model.text.blocks;
    const states0 = states.length;
    for (let n = 3; n >= 1; n--) {
      const next = 'abab'.slice(0, n);
      const { pages } = withBlock(EMPTY_EDITS, 0, block!, { edit: typeInto(originalText(block!), next, n).text });
      painter.update({ edits: pages[0], scale: SCALE, live: { part: { block: block!.id }, shown: showBlock(model, block!, pages[0]!.blocks[block!.id]) } });
      await until(() => running === 1);
    }
    finish();
    const wanted = (): (number | undefined)[] => calls.filter(({ method }) => method === 'editPreview').map(({ args }) => (args as { changes: { blocks: { edit?: { chars: unknown[] } }[] } }).changes.blocks[0]!.edit?.chars.length);
    await until(() => wanted().at(-1) === 1 && states.length - states0 === new Set(wanted()).size);
    expect(states).not.toContain('live');
    // Not every state in between got a page of its own.
    expect(wanted()).toEqual([3, 1]);
    expect(most).toBe(1);
    painter.close();
  });

  it('says which changes it shows', async () => {
    const { painter, states, shown, model } = await setUp(textPage);
    painter.update({ edits: undefined, scale: SCALE });
    await until(() => states.length === 1);
    expect(shown()).toBeUndefined();
    const { edits, live } = typed(model, '!');
    await goLive(painter, states, { edits: edits.pages[0], scale: SCALE, live });
    expect(shown()).toEqual(edits.pages[0]);
    const last = typed(model, '!?').edits.pages[0];
    painter.update({ edits: last, scale: SCALE });
    await until(() => states.at(-1) === 'exact' && shown() === last);
    painter.close();
  });

  it('is drawn again in another size', async () => {
    const { painter, states, canvas } = await setUp(textPage);
    painter.update({ edits: undefined, scale: 1 });
    await until(() => states.includes('exact'));
    painter.update({ edits: undefined, scale: 1.5 });
    // Until then the old picture stays.
    expect(canvas.width).toBe(612);
    await until(() => canvas.width === 918);
    painter.close();
  });

  it('stays what it was when a change cannot be shown, and goes on with the next one', async () => {
    let isBroken = true;
    const { painter, states, errors, model, ink } = await setUp(textPage, { fail: ({ method }) => method === 'editPreview' && isBroken });
    painter.update({ edits: undefined, scale: SCALE });
    await until(() => states.includes('exact'));
    painter.update({ edits: typed(model, ' one').edits.pages[0], scale: SCALE });
    await until(() => errors.length > 0);
    expect(ink(50, 70, 110, 95)).toBeGreaterThan(200);
    expect(errors).toHaveLength(1);
    isBroken = false;
    painter.update({ edits: typed(model, ' and two').edits.pages[0], scale: SCALE });
    await until(() => ink(110, 70, 200, 95) > 50);
    expect(errors).toHaveLength(1);
    painter.close();
  });

  it('is left alone when the page is closed', async () => {
    const { painter, states, canvas, errors } = await setUp(textPage);
    painter.update({ edits: undefined, scale: SCALE });
    painter.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(states).toEqual([]);
    expect(errors).toEqual([]);
    expect(canvas.width).toBeLessThanOrEqual(1);
  });
});
