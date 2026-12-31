/** Pages that are merged, extracted, split or used twice bring their part of the form along. */
import { PDFArray, PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFObject } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew, splitDocument, type PagePlanItem } from '../helpers/assemble';
import { savePdf } from '@/pdf/engines/load';
import { FormReader, pageWidgets } from '@/pdf/forms/fields';
import type { FieldWidget } from '@/pdf/forms/model';
import { FontStore } from '@/pdf/text/content';
import { streamBytes } from '@/pdf/text/pdfObjects';
import { source } from '../helpers/fixtures';
import { FLAG, makeForm, string, widgetsOf } from '../helpers/forms';
import { openWithPdfjs } from '../helpers/pdfjs';
import { helvetica, rawPdf, subsetFont } from '../helpers/rawPdf';
import { loadCMap } from '../helpers/textEngine';

const Rect = [50, 700, 250, 722];
const N = (key: string): PDFName => PDFName.of(key);

const pages = (sourceIndex: number, ...list: number[]): PagePlanItem[] => list.map((page) => ({ source: sourceIndex, page }));
const extract = async (form: PDFDocument, ...list: number[]): Promise<Uint8Array> => assembleNew([source(await savePdf(form))], pages(0, ...list));
const open = (bytes: Uint8Array): Promise<PDFDocument> => PDFDocument.load(bytes, { updateMetadata: false });
const formOf = (doc: PDFDocument): PDFDict => doc.catalog.lookup(N('AcroForm'), PDFDict);
const fontNames = (doc: PDFDocument): string[] => formOf(doc).lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).keys().map((key) => key.decodeText()).sort();

/** What another reader finds in the form: for every field its pages and what it holds. */
async function fieldsOf(bytes: Uint8Array): Promise<Record<string, string[]>> {
  const found = (await (await openWithPdfjs(bytes)).getFieldObjects()) as Map<string, { page: number; value?: unknown; type: string }[]> | null;
  return Object.fromEntries([...(found ?? [])].flatMap(([name, places]) => {
    const seen = places.filter(({ page, type }) => type && page >= 0);
    return seen.length ? [[name, seen.map(({ page, value }) => `${page + 1}: ${String(value ?? '')}`)]] : [];
  }));
}
const read = async (doc: PDFDocument, page = 0): Promise<FieldWidget[]> => new FormReader(doc, new FontStore(loadCMap)).page(page);

/** Whether a text is anywhere in a file. */
const mentions = (doc: PDFDocument, text: string): boolean =>
  doc.context.enumerateIndirectObjects().some(([, object]) => object.toString().includes(text) || (object instanceof PDFRawStream && String.fromCharCode(...streamBytes(object)!).includes(text)));
const drawing = (widget: PDFDict): string => {
  const stream = widget.lookup(N('AP'), PDFDict).lookup(N('N'));
  return stream instanceof PDFRawStream ? String.fromCharCode(...streamBytes(stream)!) : '';
};

describe('a page taken out of a form', () => {
  it('keeps what its fields are called, what they hold and how they are written', async () => {
    const form = await makeForm(({ field, widget }) => {
      const person = field({ T: string('person'), FT: 'Tx', DA: string('/Helv 9 Tf 0 0 1 rg'), MaxLen: 30 });
      return [[widget({ T: string('name'), Rect, V: string('Maria') }, person)], [widget({ T: string('city'), Rect, V: string('Rotterdam') }, person)]];
    });
    const out = await extract(form, 0);
    expect(await fieldsOf(out)).toEqual({ 'person.name': ['1: Maria'] });
    const doc = await open(out);
    const [name] = await read(doc);
    expect(name).toMatchObject({ field: { name: 'person.name', kind: 'text', value: ['Maria'], maxLength: 30 }, look: { size: 9, color: '#0000ff', own: expect.any(String) } });
    expect(mentions(doc, 'Rotterdam')).toBe(false);
  });

  it('keeps a field together that is shown in several places', async () => {
    const form = await makeForm(({ field, widget }) => {
      const total = field({ T: string('total'), FT: 'Tx', V: string('5') });
      return [[widget({ Rect }, total)], [widget({ Rect }, total)], [widget({ Rect }, total)]];
    });
    const out = await extract(form, 2, 0);
    expect(await fieldsOf(out)).toEqual({ total: ['2: 5', '1: 5'] });
    expect(formOf(await open(out)).lookup(N('Fields'), PDFArray).size()).toBe(1);
  });

  for (const [how, assemble] of [['extracted', assembleNew], ['kept while others are deleted', assembleInPlace]] as const) {
    it(`keeps the buttons of a choice in order, with what each of them stands for, when it is ${how}`, async () => {
      const form = await makeForm(({ field, widget, drawing: draw }) => {
        const size = field({ T: string('size'), FT: 'Btn', Ff: FLAG.radio, V: '2', Opt: [string('Small'), string('Medium'), string('Large')] });
        const button = (state: string) => widget({ Rect: [50, 700, 62, 712], AS: state === '2' ? '2' : 'Off', AP: { N: { [state]: draw('') } } }, size);
        const [small, medium, large] = [button('0'), button('1'), button('2')];
        return [[large, small], [medium]];
      });
      const doc = await open(await assemble([source(await savePdf(form))], pages(0, 0)));
      const size = formOf(doc).lookup(N('Fields'), PDFArray).lookup(0, PDFDict);
      expect(size.lookup(N('Opt'), PDFArray).asArray().map(String)).toEqual(['(Small)', '(Large)']);
      const kids = size.lookup(N('Kids'), PDFArray);
      expect(kids.asArray().map((_, i) => String(kids.lookup(i, PDFDict).lookup(N('AS'))))).toEqual(['/Off', '/2']);
      expect((await read(doc)).map(({ field, state }) => [state, field.value])).toEqual([['2', ['2']], ['0', ['2']]]);
    });
  }

  it('writes down what the form says for all of its fields', async () => {
    const form = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect }), widget({ T: string('b'), FT: 'Tx', Rect, DA: string('/Helv 8 Tf 0 g'), Q: 0 })]], { DA: string('/Helv 14 Tf 1 0 0 rg'), Q: 1 });
    const [a, b] = await read(await open(await extract(form, 0)));
    expect(a!.look).toMatchObject({ size: 14, color: '#ff0000', align: 'center' });
    expect(b!.look).toMatchObject({ size: 8, color: '#000000', align: 'left' });
  });

  it('brings only the fonts that its fields name', async () => {
    const form = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect, DA: string('/Own#20font 10 Tf 0 g') })], [widget({ T: string('b'), FT: 'Tx', Rect })]]);
    const { ref } = await subsetFont(form.context, 'abc', { whole: true });
    formOf(form).lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).set(N('Own#20font'), ref);
    expect(fontNames(await open(await extract(form, 0)))).toEqual(['Own font']);
    expect(fontNames(await open(await extract(form, 1)))).toEqual(['Helv']);
  });

  it('leaves a signature behind, with the document that was signed', async () => {
    const form = await makeForm(({ context, widget }) => {
      const V = context.register(context.obj({ Type: 'Sig', Contents: string('signed'), Reference: [{ Type: 'SigRef', Data: context.trailerInfo.Root! }] } as never) as PDFObject);
      return [[widget({ T: string('signature'), FT: 'Sig', Rect, V })], [widget({ T: string('salary'), FT: 'Tx', Rect, V: string('98000') })]];
    });
    const out = await extract(form, 0);
    const doc = await open(out);
    expect(widgetsOf(doc)[0]!.has(N('V'))).toBe(false);
    expect(formOf(doc).lookup(N('Fields'), PDFArray).size()).toBe(1);
    expect(mentions(doc, '98000')).toBe(false);
  });

  it('lets people fill in what nothing calculates any more', async () => {
    const script = { S: 'JavaScript', JS: string('AFSimple_Calculate("SUM", ["a"]);') };
    const form = await makeForm(({ widget }) => [[widget({ T: string('sum'), FT: 'Tx', Rect, Ff: FLAG.readOnly | FLAG.required, AA: { C: script } }), widget({ T: string('fixed'), FT: 'Tx', Rect, Ff: FLAG.readOnly })]]);
    const [sum, fixed] = await read(await open(await extract(form, 0)));
    expect(sum!.field).toMatchObject({ isReadOnly: false, isRequired: true });
    expect(sum!.field.isCalculated).toBeUndefined();
    expect(fixed!.field.isReadOnly).toBe(true);
  });

  it('keeps checking and formatting dates and numbers, but no other scripts', async () => {
    const script = (JS: string) => ({ S: 'JavaScript', JS: string(JS) });
    const form = await makeForm(({ field, widget }) => {
      const date = field({ T: string('date'), FT: 'Tx', AA: { K: script('AFDate_KeystrokeEx("mm/dd/yyyy");'), F: script('AFDate_FormatEx\\("mm/dd/yyyy"\\)'), V: script('check(this.getField("secret").value)') } });
      return [[widget({ Rect }, date), widget({ T: string('own'), FT: 'Tx', Rect, AA: { F: script('AFNumber_Format(2, 0, 0, 0, "", true); app.launchURL("https://example.com")'), Fo: script('AFNumber_Format(2)') } })]];
    });
    const doc = await open(await extract(form, 0));
    const [date, own] = widgetsOf(doc);
    expect(date!.lookup(N('Parent'), PDFDict).lookup(N('AA'), PDFDict).keys().map((key) => key.decodeText()).sort()).toEqual(['F', 'K']);
    expect(own!.has(N('AA'))).toBe(false);
    expect(['getField', 'launchURL'].map((text) => mentions(doc, text))).toEqual([false, false]);
  });

  it('gets out of forms whose fields contain each other', async () => {
    const form = await makeForm(({ field, widget }) => {
      const loop = field({ T: string('loop'), FT: 'Tx' });
      return [[widget({ Rect }, loop)], [widget({ T: string('b'), FT: 'Tx', Rect })]];
    });
    const loop = widgetsOf(form)[0]!.get(N('Parent')) as PDFRef;
    const dict = form.context.lookup(loop, PDFDict);
    dict.set(N('Kids'), form.context.obj([loop, loop, form.getPage(0).node.Annots()!.get(0)]));
    dict.set(N('Parent'), loop);
    const bytes = await savePdf(form);
    const started = performance.now();
    expect(await fieldsOf(await assembleInPlace([source(bytes)], pages(0, 1, 0, 0)))).toMatchObject({ b: ['1: '] });
    expect(await fieldsOf(await assembleNew([source(bytes)], pages(0, 1, 0, 0)))).toMatchObject({ b: ['1: '] });
    expect(performance.now() - started).toBeLessThan(3000);
  }, 10_000);

  it('keeps fields that are written into the list of the page itself', async () => {
    const form = await makeForm(() => [[]]);
    form.getPage(0).node.set(N('Annots'), form.context.obj([{ Type: 'Annot', Subtype: 'Widget', FT: 'Tx', T: string('inline'), V: string('Here'), Rect }] as never) as PDFObject);
    expect(await fieldsOf(await extract(form, 0))).toEqual({ inline: ['1: Here'] });
  });

  it('is a form of its own in every part of a split', async () => {
    const form = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect, V: string('1') })], [widget({ T: string('b'), FT: 'Tx', Rect, V: string('2') })]]);
    const parts = await splitDocument(source(await savePdf(form)), [[0], [1]], ['a.pdf', 'b.pdf']);
    expect(await Promise.all(parts.map(({ bytes }) => fieldsOf(bytes)))).toEqual([{ a: ['1: 1'] }, { b: ['1: 2'] }]);
  });

  it('makes no form of pages without fields', async () => {
    const form = await makeForm(({ widget }) => [[], [widget({ T: string('a'), FT: 'Tx', Rect })]]);
    expect((await open(await extract(form, 0))).catalog.has(N('AcroForm'))).toBe(false);
  });
});

describe('forms of several files', () => {
  const simple = async (value: string, names = ['name'], acroForm: Record<string, unknown> = {}): Promise<PDFDocument> =>
    makeForm(({ widget }) => [names.map((name) => widget({ T: string(name), FT: 'Tx', Rect, V: string(value) }))], acroForm);
  const merge = async (...forms: PDFDocument[]): Promise<Uint8Array> => assembleNew(await Promise.all(forms.map(async (form) => source(await savePdf(form)))), forms.flatMap((_, i) => pages(i, 0)));

  it('keep an answer each, also when their fields have the same names', async () => {
    const out = await merge(await simple('One', ['name', 'name_2']), await simple('Two'), await simple('Three', ['name', 'town']));
    expect(await fieldsOf(out)).toEqual({ name: ['1: One'], name_2: ['1: One'], name_3: ['2: Two'], name_4: ['3: Three'], town: ['3: Three'] });
  });

  it('rename whole groups of fields', async () => {
    const group = (value: string): Promise<PDFDocument> => makeForm(({ field, widget }) => {
      const parent = field({ T: string('form1[0]') });
      return [[widget({ T: string('a'), FT: 'Tx', Rect, V: string(value) }, parent), widget({ T: string('b'), FT: 'Tx', Rect, V: string(value) }, parent)]];
    });
    expect(await fieldsOf(await merge(await group('1'), await group('2')))).toEqual({ 'form1[0].a': ['1: 1'], 'form1[0].b': ['1: 1'], 'form1[0]_2.a': ['2: 2'], 'form1[0]_2.b': ['2: 2'] });
  });

  it('share the fonts that every viewer has, and tell others with the same name apart', async () => {
    const written = async (letters: string): Promise<PDFDocument> => {
      const form = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect }), widget({ T: string('b'), FT: 'Tx', Rect, DA: string('0 g /Body 11 Tf') })]]);
      formOf(form).lookup(N('DR'), PDFDict).lookup(N('Font'), PDFDict).set(N('Body'), (await subsetFont(form.context, letters)).ref);
      return form;
    };
    const doc = await open(await merge(await written('abc'), await written('xyz')));
    expect(fontNames(doc)).toEqual(['Body', 'Body_2', 'Helv']);
    const [a, b] = await read(doc, 1);
    expect([a!.look.size, b!.look.size]).toEqual([12, 11]);
    expect([a!.look.own, b!.look.own]).toEqual([expect.any(String), expect.any(String)]);
    expect(widgetsOf(doc, 1).map((widget) => String(widget.lookup(N('DA'))))).toEqual(['(/Helv 12 Tf 0 g)', `<${Buffer.from('0 g /Body_2 11 Tf').toString('hex')}>`]);
  });

  const undrawn = { NeedAppearances: PDFBool.True };

  it('leave it to viewers to draw them when all of them do', async () => {
    const plain = await rawPdf((context) => [{ content: 'BT /F1 12 Tf 50 700 Td (Letter) Tj ET', resources: { Font: { F1: helvetica(context) } } }]);
    const doc = await open(await merge(plain, await simple('One', ['a'], undrawn), await simple('Two', ['b'], undrawn)));
    expect(formOf(doc).lookup(N('NeedAppearances'))).toBe(PDFBool.True);
    expect([1, 2].map((page) => widgetsOf(doc, page)[0]!.has(N('AP')))).toEqual([false, false]);
  });

  it('are drawn when others have drawn theirs, so that viewers do not draw those again', async () => {
    const MK = { BC: [1, 0, 0], CA: string('4') };
    const stale = await makeForm(({ widget, drawing: draw }) => {
      const old = { N: draw('q 0 1 0 RG 0 0 200 22 re s Q /Tx BMC BT /Helv 12 Tf (Old) Tj ET EMC', 200, 22) };
      return [[
        widget({ T: string('changed'), FT: 'Tx', Rect, V: string('New'), AP: old, MK }),
        widget({ T: string('emptied'), FT: 'Tx', Rect, AP: old, MK }),
        widget({ T: string('on'), FT: 'Btn', Rect: [50, 600, 70, 620], V: 'Ja', AS: 'Ja', AP: { N: { Ja: draw('0 1 0 RG') } }, MK }),
        widget({ T: string('off'), FT: 'Btn', Rect: [80, 600, 100, 620], AS: 'Off', AP: { N: { Ja: draw('0 1 0 RG') } }, MK }),
      ]];
    }, undrawn);
    const other = await makeForm(({ widget, drawing: draw }) => [[widget({ T: string('other'), FT: 'Tx', Rect, V: string('Own'), AP: { N: draw('/Tx BMC (Own look) Tj EMC', 200, 22) } })]]);
    const doc = await open(await merge(other, stale));
    expect(formOf(doc).has(N('NeedAppearances'))).toBe(false);
    expect(drawing(widgetsOf(doc, 0)[0]!)).toContain('Own look');
    // As the form describes them, not as they were drawn before.
    const [changed, emptied, ...boxes] = widgetsOf(doc, 1);
    for (const text of [drawing(changed!), drawing(emptied!)]) expect([text.includes('1 0 0 RG'), text.includes('0 1 0 RG'), text.includes('Old')]).toEqual([true, false, false]);
    expect([drawing(changed!).includes('Tj'), drawing(emptied!).includes('Tj')]).toEqual([true, false]);
    for (const box of boxes) {
      const drawings = box.lookup(N('AP'), PDFDict).lookup(N('N'), PDFDict);
      expect(drawings.keys().map((key) => key.decodeText()).sort()).toEqual(['Ja', 'Off']);
      for (const key of drawings.keys()) expect(String.fromCharCode(...streamBytes(drawings.lookup(key) as PDFRawStream)!)).toContain('1 0 0 RG');
    }
    expect((await read(doc, 1)).map(({ field, state }) => [field.name, field.value, state])).toEqual([['changed', ['New'], undefined], ['emptied', [], undefined], ['on', ['Ja'], 'Ja'], ['off', [], 'Ja']]);
  });

  it('are left to viewers after all when an answer has letters that cannot be drawn here', async () => {
    const form = await simple('', ['other'], undrawn);
    widgetsOf(form)[0]!.set(N('V'), form.context.obj(string('þÿ\\140\\004') as never) as PDFObject);
    const doc = await open(await merge(await simple('One'), form));
    expect(formOf(doc).lookup(N('NeedAppearances'))).toBe(PDFBool.True);
  });

  it('join the form of the first file in Organize', async () => {
    const base = await simple('One', ['name'], { Q: 2, XFA: string('copy of all answers') });
    const out = await assembleInPlace([source(await savePdf(base)), source(await savePdf(await simple('Two')))], [...pages(1, 0), ...pages(0, 0)]);
    expect(await fieldsOf(out)).toEqual({ name: ['2: One'], name_2: ['1: Two'] });
    const doc = await open(out);
    expect((await read(doc, 0))[0]!.look.align).toBe('left');
    expect((await read(doc, 1))[0]!.look.align).toBe('right');
    expect(formOf(doc).has(N('XFA'))).toBe(false);
  });

  it('keep their names in Organize when the fields that had them are on a page that is removed', async () => {
    const base = await makeForm(({ field, widget }) => {
      const [group, other] = [field({ T: string('group'), FT: 'Tx' }), field({ T: string('other'), FT: 'Tx' })];
      return [[widget({ T: string('name'), FT: 'Tx', Rect }), widget({ Rect }, group), widget({ Rect }, other)], [widget({ Rect }, other)]];
    });
    const out = await assembleInPlace([source(await savePdf(base)), source(await savePdf(await simple('Two', ['name', 'group', 'other'])))], [...pages(1, 0), ...pages(0, 1)]);
    expect(await fieldsOf(out)).toEqual({ name: ['1: Two'], group: ['1: Two'], other: ['2: '], other_2: ['1: Two'] });
  });

  it('are told apart from fields that the form of the first file does not list', async () => {
    const base = await simple('One');
    formOf(base).delete(N('Fields'));
    const doc = await open(await assembleInPlace([source(await savePdf(base)), source(await savePdf(await simple('Two')))], [...pages(0, 0), ...pages(1, 0)]));
    expect([0, 1].map((page) => pageWidgets(doc, page)[0]!.name)).toEqual(['name', 'name_2']);
  });

  it('bring a form to a first file that has none', async () => {
    const plain = await rawPdf((context) => [{ content: 'BT /F1 12 Tf 50 700 Td (Letter) Tj ET', resources: { Font: { F1: helvetica(context) } } }]);
    const out = await assembleInPlace([source(await savePdf(plain)), source(await savePdf(await simple('Two')))], [...pages(0, 0), ...pages(1, 0)]);
    expect(await fieldsOf(out)).toEqual({ name: ['2: Two'] });
  });
});

describe('a page that is used twice', () => {
  const twice = async (inPlace: boolean, form: PDFDocument, ...list: number[]): Promise<Uint8Array> =>
    (inPlace ? assembleInPlace : assembleNew)([source(await savePdf(form))], pages(0, ...list));

  for (const [how, inPlace] of [['a new document', false], ['the same document', true]] as const) {
    it(`has fields of its own each time, in ${how}`, async () => {
      const form = await makeForm(({ field, widget }) => {
        const group = field({ T: string('person'), FT: 'Tx' });
        return [[widget({ T: string('name'), Rect, V: string('Maria') }, group)], [widget({ T: string('town'), Rect, V: string('Oslo') }, group)]];
      });
      const out = await twice(inPlace, form, 0, 1, 0);
      expect(await fieldsOf(out)).toEqual({ 'person.name': ['1: Maria'], 'person.town': ['2: Oslo'], 'person_2.name': ['3: Maria'] });
    });

    it(`has notes of its own each time, in ${how}`, async () => {
      const doc = await rawPdf((context) => {
        const [note, popup, reply] = [context.nextRef(), context.nextRef(), context.nextRef()];
        context.assign(note, context.obj({ Type: 'Annot', Subtype: 'Text', Rect, Contents: string('Question'), Popup: popup } as never) as PDFObject);
        context.assign(popup, context.obj({ Type: 'Annot', Subtype: 'Popup', Rect, Parent: note } as never) as PDFObject);
        context.assign(reply, context.obj({ Type: 'Annot', Subtype: 'Text', Rect, Contents: string('Answer'), IRT: note } as never) as PDFObject);
        return [{ content: '', extra: { Annots: [note, popup, reply] } }];
      });
      const out = await open(await twice(inPlace, doc, 0, 0));
      const seen = new Set<PDFObject>();
      for (const page of [0, 1]) {
        const list = out.getPage(page).node.Annots()!;
        const [note, popup, reply] = list.asArray();
        const dicts = widgetsOf(out, page);
        expect([dicts[0]!.get(N('Popup')), dicts[1]!.get(N('Parent')), dicts[2]!.get(N('IRT'))]).toEqual([popup, note, note]);
        if (page === 1) expect(dicts.map((dict) => dict.get(N('P')))).toEqual(dicts.map(() => out.getPage(1).ref));
        expect(reply).toBeInstanceOf(PDFRef);
        for (const dict of dicts) seen.add(dict);
      }
      expect(seen.size).toBe(6);
    });
  }

  it('is not read out as the first one', async () => {
    const doc = await rawPdf((context) => [{ content: '', extra: { StructParents: 3, Annots: [context.register(context.obj({ Type: 'Annot', Subtype: 'Text', Rect, StructParent: 4 } as never) as PDFObject)] } }]);
    const out = await open(await twice(true, doc, 0, 0));
    expect([0, 1].map((page) => [out.getPage(page).node.has(N('StructParents')), widgetsOf(out, page)[0]!.has(N('StructParent'))])).toEqual([[true, true], [false, false]]);
  });

  it('does not store its pictures and fonts again', async () => {
    const doc = await rawPdf(async (context) => [{ content: 'BT /F1 12 Tf 50 700 Td <0001> Tj ET', resources: { Font: { F1: (await subsetFont(context, 'abc', { whole: true })).ref } } }]);
    const bytes = await savePdf(doc);
    const [once, again] = await Promise.all([[0], [0, 0]].map((list) => assembleInPlace([source(bytes)], pages(0, ...list))));
    expect(again!.length).toBeLessThan(once!.length + 1000);
  });
});

it('fields know which pages show them after all of this', async () => {
  const form = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect })], [widget({ T: string('b'), FT: 'Tx', Rect })]]);
  const doc = await open(await assembleInPlace([source(await savePdf(form))], pages(0, 1, 0, 1)));
  expect([0, 1, 2].map((page) => pageWidgets(doc, page).map(({ name }) => name))).toEqual([['b'], ['a'], ['b_2']]);
  expect(doc.getPage(2).node.lookup(N('Annots'), PDFArray).lookup(0, PDFDict).lookup(N('Rect'), PDFArray).lookup(0, PDFNumber).asNumber()).toBe(50);
});
