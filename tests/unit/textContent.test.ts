/** The page interpreter: where every letter, image and line on a page is, and in which state it is drawn. */
import type { PDFContext, PDFObject } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { PageContent, TextShow } from '@/pdf/text/content';
import { helvetica, latin1, rawPdf, type RawPage } from '../helpers/rawPdf';
import { readContent } from '../helpers/textEngine';

type Literal = Parameters<PDFContext['obj']>[0];

/** A page with Helvetica as /F1 and the given instructions. */
const read = async (content: string, extra: (c: PDFContext) => Record<string, unknown> = () => ({}), page: Partial<RawPage> = {}): Promise<PageContent> =>
  readContent(await rawPdf((c) => [{ content, ...page, resources: { Font: { F1: helvetica(c) }, ...extra(c) } }]));

const textOf = (show: TextShow) => show.glyphs.map((g) => g.text).join('');
const at = (show: TextShow, i = 0) => [show.glyphs[i]!.x, show.glyphs[i]!.y].map((v) => Math.round(v * 1000) / 1000);

describe('text positions', () => {
  it('places letters by text matrix and advance width', async () => {
    const { shows } = await read('BT /F1 10 Tf 1 0 0 1 72 700 Tm (AB) Tj ET');
    expect(shows.map(textOf)).toEqual(['AB']);
    expect(at(shows[0]!, 0)).toEqual([72, 700]);
    expect(at(shows[0]!, 1)).toEqual([78.67, 700]);
    expect(shows[0]!.glyphs[1]!.width).toBeCloseTo(6.67);
  });

  it('applies character and word spacing, scaling, rise and TJ adjustments', async () => {
    const { shows } = await read('BT /F1 10 Tf 2 Tc 3 Tw 50 Tz 4 Ts 100 200 Td [(A ) -1000 (B)] TJ ET');
    const [show] = shows;
    expect(at(show!, 0)).toEqual([100, 204]);
    expect(at(show!, 1)).toEqual([104.335, 204]); // (6.67 + 2) / 2
    expect(at(show!, 2)).toEqual([113.225, 204]); // (2.78 + 2 + 3) / 2, then 10 / 2
    expect(show!.adjust).toEqual([0, 0, -1000, 0]);
  });

  it('follows the line operators', async () => {
    const { shows } = await read('BT /F1 10 Tf 50 500 TD (a) Tj 0 -12 TD (b) Tj T* (c) Tj (d) \' 1 2 (e) " ET');
    expect(shows.map((s) => at(s)[1])).toEqual([500, 488, 476, 464, 452]);
    expect(shows[4]!.state.wordSpacing).toBe(1);
    expect(shows[4]!.state.charSpacing).toBe(2);
  });

  it('combines the text matrix with the page transformation', async () => {
    const { shows } = await read('q 2 0 0 2 10 20 cm BT 0 1 -1 0 5 5 Tm /F1 10 Tf (AB) Tj ET Q BT /F1 10 Tf (C) Tj ET');
    expect(at(shows[0]!, 0)).toEqual([20, 30]);
    expect(at(shows[0]!, 1)).toEqual([20, 43.34]);
    expect(shows[0]!.size).toBeCloseTo(20);
    expect(at(shows[1]!)).toEqual([0, 0]);
  });

  it('knows the matrices needed to continue after a string', async () => {
    const { shows } = await read('BT /F1 10 Tf 1 0 0 1 72 700 Tm (AB) Tj (C) Tj ET');
    expect(shows[1]!.tm[4]).toBeCloseTo(85.34);
    expect(shows[1]!.tlm[4]).toBe(72);
    expect(shows[0]!.advance).toBeCloseTo(13.34);
  });

  it('joins several content streams, even in the middle of a text object', async () => {
    const { shows } = await read('', undefined, { content: ['BT /F1 10 Tf 10 10 Td', '(A) Tj', 'ET'] });
    expect(shows.map(textOf)).toEqual(['A']);
  });
});

describe('graphics state', () => {
  it('restores everything with Q and reads fonts from graphics state dictionaries', async () => {
    const { shows } = await read('/G1 gs q 0.5 g /F1 5 Tf BT (a) Tj ET Q BT (b) Tj ET', (c) => ({
      ExtGState: { G1: { Type: 'ExtGState', Font: [helvetica(c, 'WinAnsiEncoding', 'Times-Roman'), 9], ca: 0.25 } },
    }));
    expect(shows.map((s) => [s.state.font!.font.baseName, s.state.size, s.state.fill.css, s.state.fillAlpha])).toEqual([
      ['Helvetica', 5, '#808080', 0.25],
      ['Times-Roman', 9, '#000000', 0.25],
    ]);
  });

  it('keeps the original colour operators next to the colour on screen', async () => {
    const { shows } = await read('BT /F1 9 Tf 1 0 0 rg (a) Tj /CS1 cs 1 scn (b) Tj /DeviceCMYK cs (c) Tj ET', () => ({
      ColorSpace: { CS1: ['Separation', 'Green', 'DeviceRGB', { FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0, 1, 0], N: 1 }] },
    }));
    expect(shows.map((s) => [s.state.fill.ops, s.state.fill.css])).toEqual([
      ['1 0 0 rg', '#ff0000'],
      ['/CS1 cs 1 scn', '#00ff00'],
      ['/DeviceCMYK cs', '#2c2e35'],
    ]);
  });

  it('tracks the clip area and where its scope ends', async () => {
    const source = 'q 10 10 200 50 re W n q 20 20 500 20 re W n BT /F1 9 Tf 20 22 Td (a) Tj ET Q BT /F1 9 Tf (b) Tj ET Q BT /F1 9 Tf (c) Tj ET';
    const { shows } = await read(source);
    expect(shows.map((s) => s.state.clip?.box)).toEqual([[20, 20, 210, 40], [10, 10, 210, 60], undefined]);
    const scope = shows[0]!.state.scope;
    expect(source.slice(scope.end!.start, scope.end!.end)).toBe('Q');
    expect(scope.end!.start).toBe(source.indexOf('Q'));
    expect(scope.outer!.clip?.box).toEqual([10, 10, 210, 60]);
    expect(scope.parent!.outer!.clip).toBeUndefined();
  });

  it('knows the state after a scope, whatever the page changes later', async () => {
    const { shows, page } = await read('0.5 g 2 0 0 2 0 0 cm q 1 0 0 rg BT /F1 9 Tf (a) Tj ET Q 0 1 0 rg 3 0 0 3 0 0 cm BT /F1 9 Tf (b) Tj ET');
    const { outer } = shows[0]!.state.scope;
    expect([outer!.fill.css, outer!.ctm, outer!.font]).toEqual(['#808080', [2, 0, 0, 2, 0, 0], undefined]);
    expect(shows[1]!.state.scope).toEqual({ unit: page, parent: undefined, outer: undefined });
  });

  it('knows where text objects end and what a page leaves unfinished', async () => {
    const source = '1 0 0 rg Q q BT /F1 9 Tf (a) Tj (b) Tj ET q 2 0 0 2 0 0 cm BT (c) Tj';
    const content = await read(source);
    const [a, b, c] = content.shows;
    expect(a!.textObject).toBe(b!.textObject);
    expect(source.slice(a!.textObject.end!.op.start, a!.textObject.end!.op.end)).toBe('ET');
    expect(c!.textObject.end).toBeUndefined();
    expect([content.openScopes, content.openText, content.strayRestores.map((op) => op.start)]).toEqual([2, true, [9]]);
  });
});

describe('forms, images and marked content', () => {
  const form = (c: PDFContext, content: string, entries: Record<string, unknown> = {}) =>
    c.register(c.flateStream(latin1(content), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], ...entries } as never)) as unknown as PDFObject;

  it('reads text inside forms, with the form matrix, clip and resources', async () => {
    const content = await read('q 1 0 0 1 100 100 cm /X1 Do Q /X1 Do', (c) => ({
      XObject: { X1: form(c, 'BT /F9 10 Tf 5 5 Td (in) Tj ET', { Matrix: [2, 0, 0, 2, 0, 0], Resources: { Font: { F9: helvetica(c) } } }) },
    }));
    expect(content.shows.map(textOf)).toEqual(['in', 'in']);
    expect(at(content.shows[0]!)).toEqual([110, 110]);
    expect(at(content.shows[1]!)).toEqual([10, 10]);
    expect(content.shows[0]!.state.clip!.box).toEqual([100, 100, 300, 300]);
    const [first, second] = content.shows.map((s) => s.unit);
    expect(first!.id).not.toBe(second!.id);
    expect(first!.parent!.unit).toBe(content.page);
    expect(first!.parent!.name).toBe('X1');
    expect(second!.parent!.op.start).toBeGreaterThan(first!.parent!.op.start);
  });

  it('lets forms without resources use those of the page and stops at endless recursion', async () => {
    const doc = await rawPdf((c) => {
      const loop = c.nextRef();
      c.assign(loop, c.flateStream(latin1('BT /F1 10 Tf (x) Tj ET /Me Do'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9] } as never));
      return [{ content: '/Me Do', resources: { Font: { F1: helvetica(c) }, XObject: { Me: loop } } }];
    });
    const { shows } = await readContent(doc);
    expect(shows.length).toBeGreaterThan(0);
    expect(shows.length).toBeLessThan(30);
  });

  it('finds images, inline images and their place on the page', async () => {
    const { images } = await read('q 200 0 0 100 50 60 cm /Im1 Do Q q 10 0 0 10 5 5 cm BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q', (c) => ({
      XObject: { Im1: c.register(c.flateStream(latin1('\x00\x00\x00'), { Type: 'XObject', Subtype: 'Image', Width: 1, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 })) },
    }));
    expect(images.map((i) => [i.inline, i.pixelWidth, i.matrix])).toEqual([
      [false, 1, [200, 0, 0, 100, 50, 60]],
      [true, 1, [10, 0, 0, 10, 5, 5]],
    ]);
    expect(images[0]!.name).toBe('Im1');
  });

  it('reports marked content with replacement text', async () => {
    const { shows } = await read(
      '/P <</MCID 7>> BDC BT /F1 9 Tf /Span <</ActualText (\\255)>> BDC (-) Tj EMC (a) Tj ET EMC /Span /MC0 BDC BT (b) Tj ET EMC',
      () => ({ Properties: { MC0: { MCID: 9 } } }),
    );
    expect(shows.map((s) => [s.state.marked?.tag, s.state.marked?.mcid, s.state.marked?.actualText])).toEqual([
      ['Span', undefined, '\u00ad'],
      ['P', 7, undefined],
      ['Span', 9, undefined],
    ]);
    expect(shows[0]!.state.marked!.parent!.mcid).toBe(7);
  });

  it('reads glyphs the way the file says they read', async () => {
    const span = (text: string, glyphs: string): string => `/Span <</ActualText ${text}>> BDC (${glyphs}) Tj EMC`;
    const { shows } = await read(`BT /F1 9 Tf ${span('(co)', 'xy')} ${span('<FEFF00660066>', 'z')} ${span('()', '-')} ${span('(longer text)', 'as is')} ET`);
    expect(shows.map(textOf)).toEqual(['co', 'ff', '\u00ad', 'as is']);
  });

  it('names fonts without an object number after their content', async () => {
    const font = (base: string) => ({ Type: 'Font', Subtype: 'Type1', BaseFont: base, Encoding: 'WinAnsiEncoding' });
    const doc = await rawPdf(() => [
      { content: 'BT /F1 9 Tf (a) Tj /F2 9 Tf (b) Tj ET', resources: { Font: { F1: font('Helvetica'), F2: font('Courier') } } },
      { content: 'BT /X 9 Tf (c) Tj ET', resources: { Font: { X: font('Courier') } } },
    ]);
    const keys = (content: Awaited<ReturnType<typeof readContent>>) => content.shows.map((show) => show.state.font!.font.key);
    const [first, second] = [keys(await readContent(doc, 0)), keys(await readContent(doc, 1))];
    expect(second[0]).toBe(first[1]);
    expect(first[0]).not.toBe(first[1]);
  });

  it('leaves out layers that are switched off', async () => {
    const doc = await rawPdf((c) => {
      const off = c.register(c.obj({ Type: 'OCG' } as Literal) as PDFObject);
      const on = c.register(c.obj({ Type: 'OCG' } as Literal) as PDFObject);
      return [{ content: '/OC /Off BDC BT /F1 9 Tf (hidden) Tj ET EMC /OC /On BDC BT /F1 9 Tf (shown) Tj ET EMC', resources: { Font: { F1: helvetica(c) }, Properties: { Off: off, On: on } }, extra: { TestLayers: [off, on] } }];
    });
    const { context, catalog } = doc;
    const layers = doc.getPage(0).node.get(context.obj('TestLayers')) as unknown as { get(i: number): PDFObject };
    catalog.set(context.obj('OCProperties'), context.obj({ OCGs: [layers.get(0), layers.get(1)], D: { OFF: [layers.get(0)] } } as unknown as Literal) as PDFObject);
    expect((await readContent(doc)).shows.map(textOf)).toEqual(['shown']);
  });
});

describe('lines and covers', () => {
  it('collects thin rectangles and strokes that can be underlines', async () => {
    const { rules } = await read('1 0 0 rg 72 698 40 0.6 re f 0 0 1 RG 0.5 w 10 20 m 90 20 l S 0 0 300 300 re f 10 10 m 50 60 l S');
    expect(rules.map((r) => [r.box.map((v) => Math.round(v * 100) / 100), r.css])).toEqual([
      [[72, 698, 112, 698.6], '#ff0000'],
      [[10, 19.75, 90, 20.25], '#0000ff'],
    ]);
  });

  it('knows which text is invisible or painted over', async () => {
    const { shows } = await read('BT /F1 10 Tf 3 Tr 50 50 Td (ghost) Tj 0 Tr 0 50 Td (under) Tj 0 50 Td (seen) Tj ET 1 g 40 95 100 20 re f BT 50 100 Td (over) Tj ET');
    expect(shows.map((s) => [textOf(s), s.hidden])).toEqual([['ghost', 'invisible'], ['under', 'covered'], ['seen', undefined], ['over', undefined]]);
  });
});

describe('damaged pages', () => {
  it('accepts resources that are stored as a stream', async () => {
    const doc = await rawPdf((c) => [{ content: 'BT /F1 9 Tf (ok) Tj ET', resources: { Font: { F1: helvetica(c) } } }]);
    const { node } = doc.getPage(0);
    const { context } = doc;
    const stream = context.stream('', { Font: { F1: (node.Resources()!.lookup(context.obj('Font')) as unknown as { get(k: unknown): PDFObject }).get(context.obj('F1')) } } as never);
    node.set(context.obj('Resources'), context.register(stream));
    expect((await readContent(doc)).shows.map(textOf)).toEqual(['ok']);
  });

  it('survives missing fonts, unbalanced operators and wrong operands', async () => {
    const { shows } = await read('Q Q /Nope 12 Tf BT (lost) Tj /F1 10 Tf (a) Td (kept) Tj EMC ET ET 1 0 0 1 cm /None Do /None gs BT (also) Tj');
    expect(shows.map(textOf)).toEqual(['kept', 'also']);
  });

  it('reads as much as possible of a cut off stream', async () => {
    const doc = await rawPdf((c) => [{ content: `BT /F1 9 Tf (start) Tj ET ${'0 0 m 10 10 l S '.repeat(300)}`, resources: { Font: { F1: helvetica(c) } } }]);
    const stream = doc.getPage(0).node.lookup(doc.context.obj('Contents')) as unknown as { contents: Uint8Array };
    stream.contents = stream.contents.slice(0, stream.contents.length - 9);
    expect((await readContent(doc)).shows.map(textOf)).toEqual(['start']);
  });

  it('reads a page without contents or resources', async () => {
    const doc = await rawPdf(() => [{ content: '' }]);
    doc.getPage(0).node.delete(doc.context.obj('Contents'));
    doc.getPage(0).node.delete(doc.context.obj('Resources'));
    expect((await readContent(doc)).shows).toEqual([]);
  });
});
