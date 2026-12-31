/** Totals and formats in real forms: which are found, in which order they are worked out, and what the saved form shows. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { savePdf } from '@/pdf/engines/load';
import { FormReader, textOf } from '@/pdf/forms/fields';
import { fillForm } from '@/pdf/forms/fill';
import type { Answers, Calculation, FormField } from '@/pdf/forms/model';
import { BundledFonts } from '@/pdf/text/bundledFonts';
import { FontStore } from '@/pdf/text/content';
import { streamBytes } from '@/pdf/text/pdfObjects';
import { FLAG, makeForm, ordered, script, string, widgetsOf, type FormTools } from '../helpers/forms';
import { renderPage } from '../helpers/pdfjs';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

const Rect = [50, 700, 250, 722];
const sum = (...names: string[]): string => `AFSimple_Calculate("SUM", new Array (${names.map((name) => `"${name}"`).join(', ')}));`;
const reader = (doc: PDFDocument): FormReader => new FormReader(doc, new FontStore(loadCMap));

type Extra = Record<string, unknown>;
/** Text fields below each other, each with what it does. */
const column = ({ widget }: FormTools, fields: Record<string, Extra>): PDFRef[] =>
  Object.entries(fields).map(([name, extra], i) => widget({ T: string(name), FT: 'Tx', Rect: [50, 700 - 30 * i, 250, 722 - 30 * i], ...extra }));
const form = (fields: Record<string, Extra>): Promise<PDFDocument> => makeForm((tools) => [column(tools, fields)]);
const names = (calculations: Calculation[]): string[] => calculations.map(({ field, inputs }) => `${field.name} from ${inputs.map(({ name }) => name).join(', ')}`);

describe('what a form works out', () => {
  it('is found with everything it is about', async () => {
    const doc = ordered(await makeForm((tools) => [
      column(tools, { a: { V: string('1') }, b: {} }),
      column(tools, { total: { Ff: FLAG.readOnly, AA: { C: script(sum('a', 'b')) } } }),
    ]), 'total');
    const form = reader(doc);
    const [{ field, formula, inputs }] = form.calculations() as [Calculation];
    expect(field).toMatchObject({ name: 'total', pages: [1], value: [] });
    expect(formula).toEqual({ call: 'sum', of: [{ field: 'a' }, { field: 'b' }] });
    expect(inputs).toMatchObject([{ name: 'a', value: ['1'], pages: [0] }, { name: 'b', value: [], pages: [0] }]);
    // Nobody has to fill it in.
    expect((await form.page(1)).map((widget) => widget.field)).toMatchObject([{ name: 'total', isCalculated: true, isReadOnly: true }]);
    expect((await form.page(0)).map((widget) => widget.field.isCalculated)).toEqual([undefined, undefined]);
  });

  it('is worked out after what it needs', async () => {
    const doc = ordered(await form({ tax: { AA: { C: script('event.value = getField("net").value / 4') } }, net: { AA: { C: script(sum('a', 'b')) } }, a: {}, b: {}, all: { AA: { C: script(sum('tax', 'net')) } } }), 'all', 'tax', 'net');
    expect(names(reader(doc).calculations())).toEqual(['net from a, b', 'tax from net', 'all from tax, net']);
  });

  it('can be about a whole group', async () => {
    const doc = ordered(await makeForm(({ field, widget }) => {
      const lines = field({ T: string('lines'), FT: 'Tx' });
      const inner = field({ T: string('more') }, lines);
      return [[widget({ T: string('0'), Rect }, lines), widget({ T: string('1'), Rect }, lines), widget({ T: string('x'), Rect }, inner), widget({ T: string('linesman'), FT: 'Tx', Rect }), widget({ T: string('total'), FT: 'Tx', Rect, AA: { C: script(sum('lines')) } })]];
    }), 'total');
    expect(names(reader(doc).calculations())).toEqual(['total from lines.0, lines.1, lines.more.x']);
  });

  it('can need fields that nobody sees', async () => {
    const doc = ordered(await form({ a: {}, minus: { F: 2, V: string('-1') }, turned: { F: 2, AA: { C: script('AFSimple_Calculate("PRD", new Array("a", "minus"))') } }, result: { AA: { C: script(sum('turned', 'gone')) } } }), 'turned', 'result');
    const form_ = reader(doc);
    expect(names(form_.calculations())).toEqual(['turned from a, minus', 'result from turned']);
    expect((await form_.page(0)).map(({ field }) => field.name)).toEqual(['a', 'result']);
  });

  it('has to be done by hand if it cannot be understood', async () => {
    const doc = ordered(await form({
      a: {},
      own: { Ff: FLAG.readOnly, AA: { C: script('event.value = Date.now()') } },
      missing: { AA: { C: script('event.value = getField("gone").value * 2') } },
      group: { AA: { C: script('event.value = getField("a").value + getField("own").value') } },
      egg: { AA: { C: script(sum('hen')) } }, hen: { AA: { C: script(sum('egg')) } },
      self: { AA: { C: script(sum('self', 'a')) } },
      // Nothing says that it is worked out at all.
      forgotten: { AA: { C: script(sum('a')) } },
    }), 'own', 'missing', 'group', 'egg', 'hen', 'self');
    const form_ = reader(doc);
    expect(names(form_.calculations())).toEqual(['group from a, own']);
    const fields = new Map((await form_.page(0)).map(({ field }): [string, FormField] => [field.name, field]));
    for (const name of ['own', 'missing', 'egg', 'hen', 'self', 'forgotten']) expect(fields.get(name), name).toMatchObject({ isScripted: true, isReadOnly: false });
    expect(fields.get('group')).toMatchObject({ isCalculated: true });
    expect(fields.get('a')!.isScripted).toBeUndefined();
  });

  it('does not take long in long forms', async () => {
    const rows = 1500;
    const fields: Record<string, Extra> = { 't0': {} };
    for (let i = 1; i <= rows; i++) {
      fields[`x${i}`] = {};
      fields[`t${i}`] = { AA: { C: script(sum(`t${i - 1}`, `x${i}`)) } };
    }
    const doc = ordered(await form(fields), ...Array.from({ length: 5 }, (_, i) => `t${rows - i}`));
    const list = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('Fields'), PDFArray).asArray();
    doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).set(PDFName.of('CO'), doc.context.obj([...list].reverse()));
    const before = performance.now();
    const calculations = reader(doc).calculations();
    expect(performance.now() - before).toBeLessThan(3000);
    expect(calculations).toHaveLength(rows);
    expect(calculations[0]!.field.name).toBe('t1');
    expect(calculations.at(-1)!.field.name).toBe(`t${rows}`);
  });
});

describe('formats', () => {
  it('are found where the form has them', async () => {
    const doc = await makeForm(({ field, widget, context }) => {
      const parent = field({ T: string('p'), FT: 'Tx', AA: { F: script('AFDate_FormatEx("mm/dd/yyyy");') } });
      const inStream = (context as PDFContext).register(context.flateStream('AFSpecial_Format(0);'));
      return [[
        widget({ T: string('money'), FT: 'Tx', Rect, AA: { F: script('AFNumber_Format(2, 0, 0, 0, "$", true);'), K: script('AFNumber_Keystroke(2, 0, 0, 0, "$", true);') } }),
        // The widget has actions of its own, for the mouse.
        widget({ Rect, AA: { E: script('app.beep()') } }, parent),
        widget({ T: string('zip'), FT: 'Tx', Rect, AA: { F: { S: 'JavaScript', JS: inStream } } }),
        widget({ T: string('own'), FT: 'Tx', Rect, AA: { F: script('event.value = "x"') } }),
        widget({ T: string('plain'), FT: 'Tx', Rect }),
      ]];
    });
    expect((await reader(doc).page(0)).map(({ field }) => field.format)).toEqual([
      { kind: 'number', decimals: 2, group: ',', point: '.', currency: '$', isCurrencyFirst: true }, { kind: 'date', pattern: 'mm/dd/yyyy' }, { kind: 'digits', masks: ['99999'] }, undefined, undefined,
    ]);
  });
});

async function fill(doc: PDFDocument, answers: Answers): Promise<{ doc: PDFDocument; bytes: Uint8Array }> {
  const bundled = new BundledFonts(loadFontFile);
  await fillForm(doc, answers, new FontStore(loadCMap), bundled);
  bundled.finish(doc);
  const bytes = await savePdf(doc);
  return { doc: await PDFDocument.load(bytes, { updateMetadata: false }), bytes };
}
const drawing = (dict: PDFDict): string => {
  const stream = dict.lookupMaybe(PDFName.of('AP'), PDFDict)?.lookup(PDFName.of('N'));
  return stream instanceof PDFRawStream ? String.fromCharCode(...streamBytes(stream)!) : '';
};

describe('a saved form', () => {
  it('stores what was typed and shows it the way it wants', async () => {
    const F = script('AFNumber_Format(2, 0, 3, 0, "$", true);');
    const { doc, bytes } = await fill(await form({ a: { AA: { F } }, b: { AA: { F } }, c: { AA: { F } }, d: { AA: { F: script('AFDate_FormatEx("dd-mmm-yyyy")') } } }), { a: ['1234.5'], b: ['-3'], c: ['soon'], d: ['1/5/2024'] });
    const widgets = widgetsOf(doc);
    expect(widgets.map((widget) => textOf(widget.lookup(PDFName.of('V'))))).toEqual(['1234.5', '-3', 'soon', '1/5/2024']);
    expect(widgets.map((widget) => /\((.*)\) Tj/.exec(drawing(widget))?.[1]?.replaceAll('\\', ''))).toEqual(['$1,234.50', '($3.00)', 'soon', '01-May-2024']);
    // Below zero it is red.
    const { pixel } = await renderPage(bytes, 1, 2);
    const inks = (top: number): Set<string> => {
      const found = new Set<string>();
      for (let x = 50; x < 120; x += 0.5) for (let y = top; y < top + 22; y += 0.5) {
        const [r, g, b] = pixel(x, y) as unknown as [number, number, number];
        if (g < 60 && b < 60) found.add(r > 200 ? 'red' : 'black');
      }
      return found;
    };
    expect([inks(70), inks(100)]).toEqual([new Set(['black']), new Set(['red'])]);
  });

  it('has the answers of hidden fields as well', async () => {
    const { doc } = await fill(await form({ a: {}, helper: { F: 2 }, tiny: { Rect: [10, 10, 10, 10] } }), { a: ['1'], helper: ['-1'], tiny: ['5'] });
    expect(widgetsOf(doc).map((widget) => textOf(widget.lookup(PDFName.of('V'))))).toEqual(['1', '-1', '5']);
  });
});
