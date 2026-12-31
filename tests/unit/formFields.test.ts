/** What the form fields of a page are, and what stands in them. */
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFName, PDFString, type PDFDocument } from '@cantoo/pdf-lib';
import { FormReader } from '@/pdf/forms/fields';
import type { FieldWidget } from '@/pdf/forms/model';
import { FontStore } from '@/pdf/text/content';
import { FLAG, makeForm, string } from '../helpers/forms';
import { drawnFont } from '../helpers/rawPdf';
import { loadCMap } from '../helpers/textEngine';

const read = (doc: PDFDocument, page = 0): Promise<FieldWidget[]> => new FormReader(doc, new FontStore(loadCMap)).page(page);
const Rect = [50, 700, 250, 722];

describe('text fields', () => {
  it('have a full name, an answer and a look', async () => {
    const doc = await makeForm(({ field, widget }) => {
      const person = field({ T: string('person'), FT: 'Tx', V: string('Maria'), DA: string('/Helv 9 Tf 0 0 1 rg') });
      return [[widget({ T: string('first'), TU: string('First name'), Rect: [250, 722, 50, 700], Q: 2, MK: { BG: [1, 1, 0.8], BC: [0] }, BS: { W: 2 } }, person), widget({ T: string('age'), Rect, FT: 'Tx', V: string('32') })]];
    });
    const [first, age] = await read(doc);
    expect(first).toEqual({
      field: { name: 'person.first', label: 'First name', kind: 'text', value: ['Maria'], isReadOnly: false, isRequired: false, pages: [0] },
      box: [50, 700, 250, 722], turn: 0,
      look: { font: 'arimo-regular', own: expect.any(String), size: 9, color: '#0000ff', align: 'right', background: '#ffffcc', border: 2 }, isUndrawn: true,
    });
    expect(age).toMatchObject({ field: { name: 'age', label: 'age', value: ['32'] }, look: { size: 12, color: '#000000', align: 'left', border: 1 } });
    expect(age!.look.background).toBeUndefined();
  });

  it('say what can be written into them', async () => {
    const doc = await makeForm(({ widget }) => [[
      widget({ T: string('a'), FT: 'Tx', Rect, Ff: FLAG.multiline | FLAG.required }),
      widget({ T: string('b'), FT: 'Tx', Rect, Ff: FLAG.comb, MaxLen: 8 }),
      widget({ T: string('c'), FT: 'Tx', Rect, Ff: FLAG.password | FLAG.readOnly }),
      // Cells need a number of them.
      widget({ T: string('d'), FT: 'Tx', Rect, Ff: FLAG.comb }),
    ]]);
    const fields = (await read(doc)).map(({ field }) => field);
    expect(fields[0]).toMatchObject({ isMultiline: true, isRequired: true, value: [] });
    expect(fields[1]).toMatchObject({ isComb: true, maxLength: 8 });
    expect(fields[2]).toMatchObject({ isPassword: true, isReadOnly: true });
    expect(fields[3]!.isComb).toBeUndefined();
  });

  it('know all pages that show them', async () => {
    const doc = await makeForm(({ field, widget }) => {
      const same = field({ T: string('name'), FT: 'Tx' });
      return [[widget({ Rect }, same), widget({ Rect }, same)], [widget({ T: string('other'), FT: 'Tx', Rect })], [widget({ Rect }, same)]];
    });
    expect((await read(doc)).map(({ field }) => field.pages)).toEqual([[0, 2], [0, 2]]);
    expect((await read(doc, 1))[0]!.field.pages).toEqual([1]);
  });

  it('say when the page does not show what stands in them', async () => {
    const build = (acroForm = {}): Promise<PDFDocument> => makeForm(({ widget, drawing }) => {
      const N = drawing('');
      return [[widget({ T: string('a'), FT: 'Tx', Rect, V: string('Maria') }), widget({ T: string('b'), FT: 'Tx', Rect, V: string('Maria'), AP: { N } }), widget({ T: string('c'), FT: 'Tx', Rect }), widget({ T: string('d'), FT: 'Btn', Rect, AS: 'Yes' })]];
    }, acroForm);
    expect((await read(await build())).map(({ isUndrawn }) => !!isUndrawn)).toEqual([true, false, false, true]);
    // Viewers draw all fields themselves when the form asks for it.
    expect((await read(await build({ NeedAppearances: true })))[0]!.isUndrawn).toBeUndefined();
  });

  it('have lines, however their ends are written', async () => {
    const doc = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect, Ff: FLAG.multiline, V: string('one\rtwo\r\nthree\nfour') })]]);
    expect((await read(doc))[0]!.field.value).toEqual(['one\ntwo\nthree\nfour']);
  });

  it('use the fonts of the form', async () => {
    const doc = await makeForm(({ widget }) => [['/TiBo 0 Tf 0.5 g', '/CourierNewPSMT 10 Tf 0 1 1 0 k', '/Unknown 10 Tf', 'broken'].map((DA, i) => widget({ T: string(`f${i}`), FT: 'Tx', Rect, DA: string(DA) }))]);
    expect((await read(doc)).map(({ look }) => [look.font, look.size, look.color])).toEqual([
      ['tinos-bold', 0, '#808080'], ['cousine-regular', 10, '#ff2e17'], ['arimo-regular', 10, '#000000'], ['arimo-regular', 0, '#000000'],
    ]);
  });

  it('say which font of the form their answers are written with', async () => {
    const doc = await makeForm(({ widget }) => [['/Helv 10 Tf', '/ZaDb 10 Tf', '/Unknown 10 Tf', '/T3 10 Tf'].map((DA, i) => widget({ T: string(`f${i}`), FT: 'Tx', Rect, DA: string(DA) }))]);
    const fonts = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict).lookup(PDFName.of('DR'), PDFDict).lookup(PDFName.of('Font'), PDFDict);
    fonts.set(PDFName.of('T3'), drawnFont(doc.context, 'abc', 1000));
    const [helvetica, dingbats, unknown, drawn] = (await read(doc)).map(({ look }) => look.own);
    expect(helvetica).toBeDefined();
    expect(dingbats).toBeDefined();
    expect(dingbats).not.toBe(helvetica);
    // The form has no such font, and drawings are not letters that something can be written with.
    expect([unknown, drawn]).toEqual([undefined, undefined]);
  });

  it('can be filled in by hand when other apps would calculate them', async () => {
    const doc = await makeForm(({ widget }) => {
      const AA = { C: { S: 'JavaScript', JS: string('AFSimple_Calculate("SUM", new Array("a", "b"));') } };
      return [[widget({ T: string('total'), FT: 'Tx', Rect, Ff: FLAG.readOnly, AA }), widget({ T: string('fixed'), FT: 'Tx', Rect, Ff: FLAG.readOnly, AA: { K: AA.C } })]];
    });
    expect((await read(doc)).map(({ field }) => [field.isReadOnly, field.isCalculated])).toEqual([[false, true], [true, undefined]]);
  });

  it('can be turned', async () => {
    const doc = await makeForm(({ widget }) => [[90, 180, -90, 45].map((R, i) => widget({ T: string(`f${i}`), FT: 'Tx', Rect, MK: { R } }))]);
    expect((await read(doc)).map(({ turn }) => turn)).toEqual([90, 180, 270, 0]);
  });
});

describe('boxes to tick', () => {
  it('know the answer they stand for', async () => {
    const doc = await makeForm(({ widget, drawing }) => {
      const N = { Yes: drawing('0 0 12 12 re f'), Off: drawing('') };
      return [[widget({ T: string('on'), FT: 'Btn', Rect, V: 'Yes', AS: 'Yes', AP: { N } }), widget({ T: string('off'), FT: 'Btn', Rect, V: 'Off', AS: 'Off', AP: { N } }), widget({ T: string('shown'), FT: 'Btn', Rect, AS: 'Yes', AP: { N } })]];
    });
    expect((await read(doc)).map(({ field, state }) => [field.kind, field.value, state])).toEqual([['check', ['Yes'], 'Yes'], ['check', [], 'Yes'], ['check', ['Yes'], 'Yes']]);
  });

  it('can belong together', async () => {
    const doc = await makeForm(({ field, widget, drawing }) => {
      const group = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio | FLAG.noToggleToOff, V: 'M' });
      return [['S', 'M', 'L'].map((state) => widget({ Rect, AS: state === 'M' ? state : 'Off', AP: { N: { [state]: drawing('0 0 12 12 re f') } } }, group))];
    });
    const widgets = await read(doc);
    expect(widgets.map(({ state }) => state)).toEqual(['S', 'M', 'L']);
    for (const { field } of widgets) expect(field).toMatchObject({ name: 'size', kind: 'radio', value: ['M'], isSticky: true });
  });

  it('get a state when the form draws none', async () => {
    const doc = await makeForm(({ field, widget }) => {
      const group = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio });
      return [[widget({ T: string('check'), FT: 'Btn', Rect }), widget({ Rect }, group), widget({ Rect }, group)]];
    });
    expect((await read(doc)).map(({ state }) => state)).toEqual(['Yes', '1', '2']);
  });
});

describe('choices', () => {
  it('have options, with other names for people', async () => {
    const doc = await makeForm(({ widget }) => {
      const Opt = [[string('de'), string('Germany')], [string('fr'), string('France')], string('Other')];
      return [[
        widget({ T: string('one'), FT: 'Ch', Rect, Ff: FLAG.combo, Opt, V: string('fr') }),
        widget({ T: string('many'), FT: 'Ch', Rect, Ff: FLAG.multiSelect, Opt, V: [string('de'), string('Other')] }),
        widget({ T: string('own'), FT: 'Ch', Rect, Ff: FLAG.combo | FLAG.edit, Opt, V: string('Spain') }),
        widget({ T: string('label'), FT: 'Ch', Rect, Ff: FLAG.combo, Opt, V: string('Germany') }),
        widget({ T: string('index'), FT: 'Ch', Rect, Opt, I: [2] }),
      ]];
    });
    const fields = (await read(doc)).map(({ field }) => field);
    expect(fields[0]).toMatchObject({ kind: 'choice', value: ['fr'], options: [{ value: 'de', label: 'Germany' }, { value: 'fr', label: 'France' }, { value: 'Other', label: 'Other' }] });
    expect(fields[0]!.isList).toBeUndefined();
    expect(fields[1]).toMatchObject({ isList: true, isMultiple: true, value: ['de', 'Other'] });
    expect(fields[2]).toMatchObject({ isEditable: true, value: ['Spain'] });
    expect(fields[3]!.value).toEqual(['de']);
    expect(fields[4]!.value).toEqual(['Other']);
  });
});

describe('what is not a field to fill in', () => {
  it('is left out', async () => {
    const doc = await makeForm(({ widget, context }) => [[
      widget({ T: string('hidden'), FT: 'Tx', Rect, F: 2 }), widget({ T: string('unseen'), FT: 'Tx', Rect, F: 32 }), widget({ T: string('button'), FT: 'Btn', Rect, Ff: FLAG.push }),
      widget({ T: string('sign'), FT: 'Sig', Rect }), widget({ T: string('nowhere'), FT: 'Tx' }), widget({ T: string('flat'), FT: 'Tx', Rect: [50, 700, 50, 700] }), widget({ T: string('nothing'), Rect }),
      context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect })), widget({ T: string('yes'), FT: 'Tx', Rect }),
    ]]);
    expect((await read(doc)).map(({ field }) => field.name)).toEqual(['yes']);
  });

  it('does not stop the others from being read', async () => {
    const doc = await makeForm(({ field, widget, context }) => {
      const loop = context.nextRef();
      context.assign(loop, context.obj({ Parent: loop, FT: 'Tx', V: PDFString.of('x') }));
      return [[widget({ Rect }, loop), widget({ Rect, FT: 'Tx' }), widget({ T: string('ok'), Rect }, field({ FT: 'Tx' }))]];
    });
    doc.getPage(0).node.Annots()!.push(doc.context.obj(null));
    const widgets = await read(doc);
    expect(widgets.map(({ field }) => field.value)).toEqual([['x'], [], []]);
    // Without a name, a field is only itself.
    expect(new Set(widgets.map(({ field }) => field.name)).size).toBe(3);
    doc.getPage(0).node.set(PDFName.of('Annots'), PDFName.of('Nonsense'));
    expect(await read(doc)).toEqual([]);
  });
});
