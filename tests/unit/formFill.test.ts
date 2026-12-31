/** Writing answers into forms: what the fields hold, and how the page shows it. */
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, type PDFObject } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { savePdf } from '@/pdf/engines/load';
import { FormReader } from '@/pdf/forms/fields';
import { fillForm } from '@/pdf/forms/fill';
import type { Answers, FieldValue } from '@/pdf/forms/model';
import { BundledFonts } from '@/pdf/text/bundledFonts';
import { FontStore } from '@/pdf/text/content';
import { streamBytes } from '@/pdf/text/pdfObjects';
import { FLAG, makeForm, string, widgetsOf } from '../helpers/forms';
import { openWithPdfjs, renderPage } from '../helpers/pdfjs';
import { latin1 } from '../helpers/rawPdf';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

const Rect = [50, 700, 250, 722];

async function fill(doc: PDFDocument, answers: Answers): Promise<{ doc: PDFDocument; bytes: Uint8Array; missing: string[] }> {
  const bundled = new BundledFonts(loadFontFile);
  const missing = await fillForm(doc, answers, new FontStore(loadCMap), bundled);
  bundled.finish(doc);
  const bytes = await savePdf(doc);
  return { doc: await PDFDocument.load(bytes, { updateMetadata: false }), bytes, missing };
}
const values = async (doc: PDFDocument, page = 0): Promise<Record<string, FieldValue>> =>
  Object.fromEntries((await new FormReader(doc, new FontStore(loadCMap)).page(page)).map(({ field }) => [field.name, field.value]));
const entry = (dict: PDFDict, ...path: string[]): PDFObject | undefined => path.reduce<PDFObject | undefined>((at, key) => (at instanceof PDFDict ? at : at instanceof PDFRawStream ? at.dict : undefined)?.lookup(PDFName.of(key)), dict);
/** What draws the answer. */
const drawing = (dict: PDFDict, state?: string): string => {
  const stream = entry(dict, 'AP', 'N', ...(state ? [state] : []));
  return stream instanceof PDFRawStream ? String.fromCharCode(...streamBytes(stream)!).replace(/\s+/g, ' ').trim() : '';
};
const dark = (r: number, g: number, b: number): boolean => r + g + b < 250;
/** The part of a page (from the top left corner) that has ink on it. */
async function ink(bytes: Uint8Array, [x0, y0, x1, y1]: number[], page = 1, matches = dark): Promise<number[] | undefined> {
  const { pixel } = await renderPage(bytes, page, 2);
  let box: number[] | undefined;
  for (let x = x0!; x < x1!; x += 0.5) for (let y = y0!; y < y1!; y += 0.5) if (matches(...(pixel(x, y).slice(0, 3) as [number, number, number]))) box = box ? [Math.min(box[0]!, x), Math.min(box[1]!, y), Math.max(box[2]!, x), Math.max(box[3]!, y)] : [x, y, x, y];
  return box;
}

describe('text', () => {
  it('is stored and drawn with the font of the form', async () => {
    const doc = await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', Rect, V: string('Old'), RV: string('<b>Old</b>') }), widget({ T: string('other'), FT: 'Tx', Rect: [50, 600, 250, 622], V: string('Stays') })]], { XFA: string('copy of all answers') });
    const { doc: out, bytes } = await fill(doc, { name: ['Maria (it’s me) \\ 5 €'] });
    expect(await values(out)).toEqual({ name: ['Maria (it’s me) \\ 5 €'], other: ['Stays'] });
    const [name, other] = widgetsOf(out) as [PDFDict, PDFDict];
    expect(drawing(name)).toContain('/Tx BMC');
    expect(drawing(name)).toContain('/Helv 12 Tf');
    expect(entry(name, 'AP', 'N', 'Resources', 'Font', 'Helv', 'BaseFont')).toBe(PDFName.of('Helvetica'));
    expect(entry(name, 'RV')).toBeUndefined();
    expect(entry(other, 'AP')).toBeUndefined();
    expect(entry(out.catalog, 'AcroForm', 'XFA')).toBeUndefined();
    // 792 high: the field is 70 to 92 from the top.
    const [left, top, right, bottom] = (await ink(bytes, [0, 0, 612, 150])) as [number, number, number, number];
    expect(left).toBeGreaterThan(51.5);
    expect(right).toBeLessThan(180);
    expect(top).toBeGreaterThan(73);
    expect(bottom).toBeLessThan(89);
  });

  it('is read by other programs', async () => {
    const { bytes } = await fill(await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', Rect, Ff: FLAG.multiline })]]), { name: ['Žluťoučký\nkůň'] });
    const pdf = await openWithPdfjs(bytes);
    const [annotation] = await (await pdf.getPage(1)).getAnnotations();
    expect((annotation as { fieldValue: string }).fieldValue).toMatch(/^Žluťoučký[\r\n]kůň$/);
  });

  it('is the same everywhere the field appears', async () => {
    const doc = await makeForm(({ field, widget }) => {
      const same = field({ T: string('name'), FT: 'Tx' });
      return [[widget({ Rect }, same), widget({ Rect: [50, 600, 250, 612], DA: string('/Helv 0 Tf 1 0 0 rg') }, same)], [widget({ Rect }, same), widget({ T: string('name'), FT: 'Tx', Rect: [50, 600, 250, 622] })]];
    });
    const { doc: out } = await fill(doc, { name: ['Maria'] });
    expect([0, 1].flatMap((page) => widgetsOf(out, page)).map((dict) => /\/Helv [\d.]+ Tf/.exec(drawing(dict))?.[0])).toEqual(['/Helv 12 Tf', '/Helv 7.41 Tf', '/Helv 12 Tf', '/Helv 12 Tf']);
    // The answer belongs to the field, and to the other one with the same name.
    expect(entry(widgetsOf(out)[0]!, 'V')).toBeUndefined();
    expect(await values(out)).toEqual({ name: ['Maria'] });
    expect(await values(out, 1)).toEqual({ name: ['Maria'] });
  });

  it('keeps the frame and what else the form has drawn', async () => {
    const { doc: out } = await fill(
      await makeForm(({ widget, drawing: draw }) => [[
        widget({ T: string('a'), FT: 'Tx', Rect, AP: { N: draw('q 1 1 0 rg 0 0 200 22 re f 0 0 m 200 22 l S Q /Tx BMC q BT /Helv 12 Tf (Old) Tj ET Q EMC', 200, 22) } }),
        widget({ T: string('b'), FT: 'Tx', Rect, AP: { N: draw('1 0 0 1 0 0 cm q q 0 0 m 200 22 l S Q', 200, 22) } }),
      ]]),
      { a: ['New'], b: ['New'] },
    );
    const [a, b] = widgetsOf(out).map((dict) => drawing(dict)) as [string, string];
    expect(a).toContain('1 1 0 rg 0 0 200 22 re f 0 0 m 200 22 l S');
    expect(a).not.toContain('(Old)');
    expect(a).toContain('New');
    expect(b).toContain('0 0 m 200 22 l S');
    for (const text of [a, b]) expect(text.match(/\bq\b/g)!.length).toBe(text.match(/\bQ\b/g)!.length);
  });

  it('replaces drawings that cannot be told apart from the old answer', async () => {
    const { doc: out, bytes } = await fill(
      await makeForm(({ widget, drawing: draw }) => [[
        widget({ T: string('text'), FT: 'Tx', Rect, MK: { BG: [0.5, 1, 0.5], BC: [1, 0, 0] }, BS: { W: 2 }, AP: { N: draw('BT /Helv 12 Tf (Old) Tj ET', 200, 22) } }),
        widget({ T: string('size'), FT: 'Tx', Rect, AP: { N: draw('0 0 10 5 re f /Tx BMC EMC', 10, 5) } }),
      ]]),
      { text: ['New'], size: ['New'] },
    );
    const [text, size] = widgetsOf(out).map((dict) => drawing(dict)) as [string, string];
    expect(text).not.toContain('(Old)');
    expect(size).not.toContain('0 0 10 5 re');
    const { pixel } = await renderPage(bytes, 1, 2);
    expect(pixel(200, 81).slice(0, 3)).toEqual([128, 255, 128]);
    expect(pixel(50.5, 81).slice(0, 3)).toEqual([255, 0, 0]);
  });

  it('gets its frame back when the old answer was drawn together with it', async () => {
    const MK = { BG: [1, 1, 0], BC: [0, 0, 1] };
    const old = (extra = ''): string => `/Tx BMC q ${extra} BT /Helv 12 Tf (Old) Tj ET Q EMC`;
    const { doc: out } = await fill(
      await makeForm(({ widget, drawing: draw }) => [[
        widget({ T: string('together'), FT: 'Tx', Rect, MK, AP: { N: draw(old('1 1 0 rg 0 0 200 22 re f 0 0 1 RG 0.5 0.5 199 21 re s'), 200, 22) } }),
        // Nobody has seen these colours so far.
        widget({ T: string('plain'), FT: 'Tx', Rect, MK, AP: { N: draw(old(), 200, 22) } }),
      ]]),
      { together: ['New'], plain: ['New'] },
    );
    const [together, plain] = widgetsOf(out).map((dict) => drawing(dict)) as [string, string];
    expect(together).toContain('1 1 0 rg 0 0 200 22 re f');
    expect(together).toContain('0 0 1 RG');
    expect(plain).not.toContain(' re f');
  });

  it('can be removed again', async () => {
    const { doc: out } = await fill(await makeForm(({ widget, drawing: draw }) => [[widget({ T: string('a'), FT: 'Tx', Rect, V: string('Old'), AP: { N: draw('/Tx BMC BT /Helv 12 Tf (Old) Tj ET EMC', 200, 22) } })]]), { a: [] });
    expect(await values(out)).toEqual({ a: [] });
    expect(drawing(widgetsOf(out)[0]!)).not.toContain('Tj');
  });

  it('is written in other fonts when the one of the form lacks letters', async () => {
    const { doc: out, bytes, missing } = await fill(await makeForm(({ widget }) => [[widget({ T: string('name'), FT: 'Tx', Rect })]]), { name: ['Maria Иванова 山'] });
    expect(missing).toEqual(['山']);
    const fonts = entry(widgetsOf(out)[0]!, 'AP', 'N', 'Resources', 'Font') as PDFDict;
    expect(fonts.keys().map((key) => entry(fonts, key.decodeText(), 'BaseFont')!.toString().replace(/[A-Z]{6}\+/, '')).sort()).toEqual(['/Arimo', '/Helvetica']);
    expect(await values(out)).toEqual({ name: ['Maria Иванова 山'] });
    // Other viewers may have a font for it.
    expect(entry(out.catalog, 'AcroForm', 'NeedAppearances')).toBe(PDFBool.True);
    expect((await ink(bytes, [0, 60, 612, 100]))![2]).toBeGreaterThan(125);
  });

  it('follows the direction of the field', async () => {
    // A tall field for text that runs upwards.
    const { bytes } = await fill(await makeForm(({ widget }) => [[widget({ T: string('up'), FT: 'Tx', Rect: [50, 600, 72, 720], MK: { R: 90 } }), widget({ T: string('over'), FT: 'Tx', Rect: [100, 600, 300, 622], MK: { R: 180 } })]]), { up: ['Maria'], over: ['Maria'] });
    const [left, top, right, bottom] = (await ink(bytes, [40, 60, 90, 200])) as [number, number, number, number];
    expect(left).toBeGreaterThan(54);
    expect(right).toBeLessThan(70);
    // It starts at the lower end, 192 from the top.
    expect(bottom).toBeGreaterThan(185);
    expect(top).toBeGreaterThan(150);
    expect((await ink(bytes, [90, 160, 310, 200]))![2]).toBeGreaterThan(293);
  });

  it('has a letter in each cell', async () => {
    const { bytes } = await fill(await makeForm(({ widget }) => [[widget({ T: string('code'), FT: 'Tx', Rect, Ff: FLAG.comb, MaxLen: 10, MK: { BC: [1, 0, 0] } })]]), { code: ['lll'] });
    for (const i of [0, 1, 2]) {
      const [left, , right] = (await ink(bytes, [51 + 20 * i, 72, 69 + 20 * i, 90], 1, (r, g, b) => r < 120 && g < 120 && b < 120)) as [number, number, number];
      expect((left + right) / 2).toBeCloseTo(60 + 20 * i, -0.3);
    }
    const { pixel } = await renderPage(bytes, 1, 2);
    expect(pixel(150, 81)[1]).toBeLessThan(160);
  });
});

describe('boxes', () => {
  it('are ticked with the drawing of the form', async () => {
    const build = (): Promise<PDFDocument> => makeForm(({ widget, drawing: draw }) => {
      const N = { Ja: draw('0 0 12 12 re f'), Off: draw('') };
      return [[widget({ T: string('a'), FT: 'Btn', Rect: [50, 700, 62, 712], AS: 'Off', V: 'Off', AP: { N } }), widget({ T: string('b'), FT: 'Btn', Rect: [50, 600, 62, 612], AS: 'Ja', V: 'Ja', AP: { N } })]];
    });
    const { doc: out, bytes } = await fill(await build(), { a: ['Ja'], b: [] });
    expect(widgetsOf(out).map((dict) => [String(entry(dict, 'V')), String(entry(dict, 'AS')), drawing(dict, 'Ja')])).toEqual([['/Ja', '/Ja', '0 0 12 12 re f'], ['/Off', '/Off', '0 0 12 12 re f']]);
    expect((await renderPage(bytes, 1, 2)).pixel(56, 86).slice(0, 3)).toEqual([0, 0, 0]);
    expect((await renderPage(bytes, 1, 2)).pixel(56, 186).slice(0, 3)).toEqual([255, 255, 255]);
  });

  it('of a group exclude each other', async () => {
    const doc = await makeForm(({ field, widget, drawing: draw }) => {
      const group = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio, V: 'S' });
      const place = (state: string, y: number): ReturnType<typeof widget> => widget({ Rect: [50, y, 62, y + 12], AS: state === 'S' ? state : 'Off', AP: { N: { [state]: draw('0 0 12 12 re f') } } }, group);
      return [[place('S', 700), place('M', 680)], [place('L', 700), place('M', 680)]];
    });
    const { doc: out } = await fill(doc, { size: ['M'] });
    expect([0, 1].flatMap((page) => widgetsOf(out, page)).map((dict) => String(entry(dict, 'AS')))).toEqual(['/Off', '/M', '/Off', '/M']);
    expect(await values(out)).toEqual({ size: ['M'] });
    expect(String(entry(widgetsOf(out)[0]!, 'Parent', 'V'))).toBe('/M');
  });

  it('get a mark when the form has none', async () => {
    const doc = await makeForm(({ field, widget }) => {
      const group = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio });
      return [['4', 'l', '8', 'u', 'n', 'H', undefined].map((CA, i) => widget({ T: string(`f${i}`), FT: 'Btn', Rect: [50 + 20 * i, 700, 62 + 20 * i, 712], MK: { ...(CA && { CA: string(CA) }), BC: [0] } })).concat(widget({ Rect: [190, 700, 202, 712] }, group))];
    });
    const { doc: out, bytes } = await fill(doc, Object.fromEntries([...Array.from({ length: 7 }, (_, i) => [`f${i}`, ['Yes']]), ['size', ['1']]]));
    expect(widgetsOf(out).map((dict) => String(entry(dict, 'AS')))).toEqual([...Array.from({ length: 7 }, () => '/Yes'), '/1']);
    for (let i = 0; i < 8; i++) expect(await ink(bytes, [52 + 20 * i, 82, 60 + 20 * i, 90]), `mark ${i}`).toBeDefined();
    const { doc: off, bytes: empty } = await fill(out, { f0: [], size: [] });
    expect(await ink(empty, [52, 82, 60, 90])).toBeUndefined();
    expect(await ink(empty, [192, 82, 200, 90])).toBeUndefined();
    expect(await ink(empty, [72, 82, 80, 90])).toBeDefined();
    expect((await values(off)).size).toEqual([]);
  });

  it('keep the names of their answers', async () => {
    // "Größe #1" in the encoding of the form.
    const state = 'Gr\xf6\xdfe #1';
    const doc = await makeForm(({ widget, drawing: draw, context }) => {
      const N = context.obj({});
      N.set(PDFName.of(state.replace('#', '#23')), draw('0 0 12 12 re f'));
      return [[widget({ T: string('a'), FT: 'Btn', Rect, AS: 'Off', AP: { N } })]];
    });
    const [widget] = await new FormReader(doc, new FontStore(loadCMap)).page(0);
    const { doc: out } = await fill(doc, { a: [widget!.state!] });
    const [dict] = widgetsOf(out);
    expect((entry(dict!, 'AS') as PDFName).decodeText()).toBe(state);
    expect(entry(dict!, 'AP', 'N', String(state).replace('#', '#23'))).toBeDefined();
    expect((await values(out)).a).toEqual([state]);
  });
});

describe('choices', () => {
  const Opt = [[string('de'), string('Germany')], [string('fr'), string('France')], [string('es'), string('Spain')]];

  it('store the value and show its name', async () => {
    const { doc: out } = await fill(await makeForm(({ widget }) => [[widget({ T: string('one'), FT: 'Ch', Ff: FLAG.combo, Rect, Opt, V: string('de'), I: [0] }), widget({ T: string('own'), FT: 'Ch', Ff: FLAG.combo | FLAG.edit, Rect, Opt, V: string('de'), I: [0] })]]), { one: ['fr'], own: ['Italy'] });
    const [one, own] = widgetsOf(out) as [PDFDict, PDFDict];
    expect((entry(one, 'V') as PDFHexString).decodeText()).toBe('fr');
    expect(String(entry(one, 'I'))).toBe('[ 1 ]');
    expect(drawing(one)).toContain('France');
    expect(entry(own, 'I')).toBeUndefined();
    expect(drawing(own)).toContain('Italy');
    expect(await values(out)).toEqual({ one: ['fr'], own: ['Italy'] });
  });

  it('can be several in a list, where they are marked', async () => {
    const { doc: out, bytes } = await fill(await makeForm(({ widget }) => [[widget({ T: string('many'), FT: 'Ch', Ff: FLAG.multiSelect, Rect: [50, 640, 250, 700], Opt })]]), { many: ['es', 'de'] });
    const [many] = widgetsOf(out);
    expect((entry(many!, 'V') as PDFArray).asArray().map((value) => (value as PDFHexString).decodeText())).toEqual(['de', 'es']);
    expect(String(entry(many!, 'I'))).toBe('[ 0 2 ]');
    const { pixel } = await renderPage(bytes, 1, 2);
    // Rows of 13.8 points from the top of the field.
    expect([100, 114, 128].map((y) => pixel(240, y).slice(0, 3))).toEqual([[153, 193, 218], [255, 255, 255], [153, 193, 218]]);
  });
});

describe('damaged and unusual forms', () => {
  it('do not stop the answer', async () => {
    const doc = await makeForm(({ widget, context }) => {
      const broken = context.register(context.stream(latin1('not compressed'), { Filter: 'FlateDecode', Subtype: 'Form' }));
      return [[
        widget({ T: string('ap'), FT: 'Tx', Rect, AP: { N: broken } }), widget({ T: string('da'), FT: 'Tx', Rect, DA: string('/Gone 10 Tf (') }),
        widget({ T: string('mk'), FT: 'Tx', Rect, MK: 'Nonsense', AP: 'Nonsense' }), context.obj({ Type: 'Annot', Subtype: 'Widget', T: PDFString.of('inline'), FT: 'Tx', Rect } as never) as never,
      ]];
    });
    doc.catalog.delete(PDFName.of('AcroForm'));
    const { doc: out } = await fill(doc, { ap: ['a'], da: ['b'], mk: ['c'], inline: ['d'], unknown: ['e'] });
    expect(await values(out)).toEqual({ ap: ['a'], da: ['b'], mk: ['c'], inline: ['d'] });
    for (const dict of widgetsOf(out)) expect(drawing(dict)).toContain('Tj');
  });
});
