/**
 * Text that is drawn on the page while it is typed. It has to look the way
 * PDF.js shows the saved file, or it would jump when that picture replaces it.
 */
import { GlobalFonts, createCanvas } from '@napi-rs/canvas';
import { beforeAll, describe, expect, it } from 'vitest';
import { drawText, isDrawable } from '@/features/editor/drawText';
import { changesOf, EMPTY_EDITS, withBlock } from '@/features/editor/edits';
import { withLine } from '@/features/editor/looks';
import { LiveFonts } from '@/features/editor/liveFonts';
import type { OpenDocument } from '@/features/editor/openDocument';
import { originalText, showBlock } from '@/features/editor/shownText';
import { restyle, typeInto, type StyledText } from '@/features/editor/typing';
import { BUNDLED_FACES } from '@/pdf/text/bundled';
import type { PageChanges, StyleInfo } from '@/pdf/text/model';
import { inProcess, openForEditing } from '../helpers/openDocument';
import { drawnFont, helvetica, rawPdf, subsetFont, type RawPage } from '../helpers/rawPdf';

const loadFace = async (id: string): Promise<string> => `Test ${id}`;
beforeAll(() => {
  for (const { id, file } of BUNDLED_FACES) GlobalFonts.registerFromPath(`public/fonts/${file}`, `Test ${id}`);
});

/** Pixels per point. */
const SCALE = 8;
type Picture = { data: Uint8ClampedArray; width: number; height: number; context: CanvasRenderingContext2D };

async function render(document: OpenDocument, changes: PageChanges): Promise<Picture> {
  const { page } = await document.exact(0, changes);
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
  const context = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  return { ...read(context, canvas), context };
}
const read = (context: CanvasRenderingContext2D, { width, height }: { width: number; height: number }): Omit<Picture, 'context'> => ({ data: context.getImageData(0, 0, width, height).data, width, height });

/** Ink that only one of both pictures has, compared with all of it. Counted in squares of one point, because edges are smoothed in different ways here. */
function difference(a: Omit<Picture, 'context'>, b: Omit<Picture, 'context'>): { share: number; ink: number } {
  let [wrong, ink] = [0, 0];
  for (let y = 0; y + SCALE <= a.height; y += SCALE) {
    for (let x = 0; x + SCALE <= a.width; x += SCALE) {
      const [one, other] = [a.data, b.data].map((data) => {
        let sum = 0;
        for (let i = 0; i < SCALE * SCALE; i++) {
          const at = ((y + Math.floor(i / SCALE)) * a.width + x + (i % SCALE)) * 4;
          sum += 765 - data[at]! - data[at + 1]! - data[at + 2]!;
        }
        return sum / 765 / SCALE ** 2;
      }) as [number, number];
      ink += Math.max(one, other);
      wrong += Math.abs(one - other);
    }
  }
  return { share: wrong / ink, ink };
}

/** Compares what is drawn while typing with the page of the saved file. */
async function compare(page: Omit<RawPage, 'resources'>, change: (text: StyledText) => StyledText): Promise<{ share: number; ink: number }> {
  const engines = inProcess();
  const document = await openForEditing(await (await rawPdf((c) => [{ ...page, resources: { Font: { F1: helvetica(c) } } }])).save({ useObjectStreams: false }), engines);
  const model = await document.read(0);
  const [block] = model.text.blocks;
  const { pages } = withBlock(EMPTY_EDITS, 0, block!, { edit: change(originalText(block!)), dx: 3, dy: -4 });
  const shown = showBlock(model, block!, pages[0]!.blocks[block!.id]);
  const fonts = new LiveFonts(engines, loadFace);
  await fonts.load(new Set(shown.text.styles.map(({ font }) => font)));
  expect(isDrawable(shown, fonts)).toBe(true);
  const live = await render(document, changesOf(pages[0], { block: block!.id }));
  drawText(live.context, shown, [SCALE, 0, 0, SCALE, 0, 0], fonts);
  return difference(read(live.context, live), await render(document, changesOf(pages[0])));
}

const all = (look: Partial<StyleInfo> | ((style: StyleInfo) => Partial<StyleInfo>)) => (text: StyledText) => restyle(text, 0, 1000, typeof look === 'function' ? look : () => look);
const LINE = 'BT /F1 14 Tf 40 120 Td (Living text) Tj ET';
const small = { mediaBox: [0, 0, 300, 200] };

describe('text that is being typed', () => {
  it.each<[string, Omit<RawPage, 'resources'>, (text: StyledText) => StyledText]>([
    ['in a bundled font', { content: LINE, ...small }, all({ font: 'tinos-regular' })],
    ['in another size and colour', { content: LINE, ...small }, all({ font: 'arimo-bold', size: 23.5, color: '#c02040' })],
    ['large', { content: LINE, ...small }, all({ font: 'caladea-regular', size: 130 })],
    ['slanted, stretched and spaced out', { content: LINE, ...small }, all({ font: 'arimo-regular', slant: 0.25, stretch: 1.3, spacing: 1.5 })],
    ['thicker than the font', { content: LINE, ...small }, all({ font: 'tinos-regular', heavy: true, size: 20 })],
    ['with lines below and through it', { content: LINE, ...small }, all((style) => ({ font: 'arimo-regular', ...withLine(style, 'underline', true), ...withLine(style, 'strike', true) }))],
    ['half transparent', { content: LINE, ...small }, all({ font: 'arimo-bold', opacity: 0.5, size: 30 })],
    ['on a turned page', { content: LINE, ...small, rotate: 90 }, all({ font: 'cousine-regular' })],
    ['in a line that goes up', { content: 'BT /F1 14 Tf 0.8 0.6 -0.6 0.8 60 40 Tm (Living text) Tj ET', ...small }, all({ font: 'tinos-italic', size: 18 })],
    ['on several lines', { content: 'BT /F1 14 Tf 40 120 Td 16 TL (Living text goes on) Tj T* (in a second line) Tj ET', ...small }, (text) => all({ font: 'arimo-regular' })(typeInto(text, 'Living text goes on and on, down in a third line of it', 55).text)],
  ])('looks the same %s', async (_, page, change) => {
    const { share, ink } = await compare(page, change);
    expect(ink).toBeGreaterThan(50);
    expect(share).toBeLessThan(0.06);
  });

  it('would be noticed if it were a quarter of a point off', async () => {
    const engines = inProcess();
    const document = await openForEditing(await (await rawPdf((c) => [{ content: LINE, ...small, resources: { Font: { F1: helvetica(c) } } }])).save({ useObjectStreams: false }), engines);
    const model = await document.read(0);
    const [block] = model.text.blocks;
    const edit = all({ font: 'tinos-regular' })(originalText(block!));
    const fonts = new LiveFonts(engines, loadFace);
    await fonts.load(['tinos-regular']);
    const live = await render(document, { blocks: [{ id: block!.id, deleted: true }] });
    drawText(live.context, showBlock(model, block!, { id: block!.id, edit }), [SCALE, 0, 0, SCALE, 2, 0], fonts);
    const off = difference(read(live.context, live), await render(document, { blocks: [{ id: block!.id, edit }] })).share;
    expect(off).toBeGreaterThan(0.2);
  });
});

describe('fonts for typing', () => {
  it('are those of the document, with their own ligatures', async () => {
    const engines = inProcess();
    const document = await openForEditing(await (await rawPdf(async (c) => {
      const font = await subsetFont(c, 'fine', { toUnicode: true });
      return [{ content: `BT /F1 12 Tf 50 700 Td ${font.encode('fine')} Tj /F2 12 Tf (Helvetica) Tj /T 12 Tf (a) Tj ET`, resources: { Font: { F1: font.ref, F2: helvetica(c), T: drawnFont(c, 'a', 10, { matrix: [0.1, 0, 0, 0.1, 0, 0] }) } } }];
    })).save({ useObjectStreams: false }), engines);
    const { text: { fonts: ids } } = await document.read(0);
    const fonts = new LiveFonts(engines, loadFace);
    expect(fonts.get(ids[0]!)).toBeUndefined();
    await Promise.all([fonts.load(ids), fonts.load(ids)]);
    const [embedded, helv, drawn] = ids.map((id) => fonts.get(id));
    expect([...embedded!.glyphs.keys()].sort()).toEqual(['e', 'f', 'i', 'n']);
    expect(embedded!.css(20)).toMatch(/^normal normal 20px "g_d\d+_f\d+", sans-serif$/);
    expect(helv!.css(20)).toContain('20px');
    expect(helv!.glyphs.get('H')).toHaveLength(1);
    // Letters that are small drawings are no font for a browser.
    expect(drawn).toBeUndefined();
    expect(engines.calls.filter(({ method }) => method === 'editFontSheet')).toHaveLength(1);
    fonts.close();
  });

  it('are asked for again when that did not work', async () => {
    let failures = 1;
    const engines = inProcess(({ method }) => method === 'editFontSheet' && failures-- > 0);
    const document = await openForEditing(await (await rawPdf((c) => [{ content: LINE, resources: { Font: { F1: helvetica(c) } } }])).save({ useObjectStreams: false }), engines);
    const { text: { fonts: ids } } = await document.read(0);
    const fonts = new LiveFonts(engines, loadFace);
    await fonts.load(ids);
    expect(fonts.get(ids[0]!)).toBeUndefined();
    await fonts.load(ids);
    expect(fonts.get(ids[0]!)).toBeDefined();
  });
});
