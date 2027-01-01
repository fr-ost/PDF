/** What the editor is told about the form and the notes of a whole document when it opens it. */
import { PDFDocument, PDFName, degrees, type PDFObject } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import type { DocumentForm } from '@/pdf/forms/model';
import { EditSession } from '@/pdf/text/session';
import { makeTextPdf, source } from '../helpers/fixtures';
import { FLAG, makeForm, ordered, script, string, type FormTools } from '../helpers/forms';
import { loadCMap, loadFontFile } from '../helpers/textEngine';

type Entries = Record<string, unknown>;

const formOf = async (doc: PDFDocument): Promise<DocumentForm> => (await EditSession.open(source(await doc.save({ updateFieldAppearances: false })), { loadCMap, loadFontFile })).form();
const signature = ({ widget }: FormTools, name: string, Rect: number[], more: Entries = {}) => widget({ T: string(name), FT: 'Sig', Rect, ...more });

describe('places for a signature', () => {
  it('are found on all pages, in the order in which people read', async () => {
    const doc = await makeForm((tools) => [
      [signature(tools, 'right', [300, 101, 500, 140]), signature(tools, 'left', [60, 100, 260, 140], { TU: string(' Tenant ') }), signature(tools, 'above', [300, 400, 500, 440])],
      [],
      [signature(tools, 'last', [60, 700, 160, 720])],
    ]);
    expect((await formOf(doc)).signatures).toEqual([
      { page: 0, area: { x: 300, y: 352, w: 200, h: 40 } },
      { page: 0, area: { x: 60, y: 652, w: 200, h: 40 }, label: 'Tenant' },
      { page: 0, area: { x: 300, y: 652, w: 200, h: 39 } },
      { page: 2, area: { x: 60, y: 72, w: 100, h: 20 } },
    ]);
  });

  it('are where people see them on pages that are turned or cropped', async () => {
    const doc = await makeForm((tools) => [0, 1].map((i) => [signature(tools, `s${i}`, [100, 600, 300, 640])]));
    doc.getPage(0).setRotation(degrees(90));
    doc.getPage(1).setCropBox(50, 92, 400, 600);
    expect((await formOf(doc)).signatures).toEqual([
      { page: 0, area: { x: 600, y: 100, w: 40, h: 200 } },
      { page: 1, area: { x: 50, y: 52, w: 200, h: 40 } },
    ]);
  });

  it('are only those that someone can still sign', async () => {
    const Rect = [100, 600, 300, 640];
    const doc = await makeForm((tools) => {
      const family = tools.field({ T: string('family'), FT: 'Sig' });
      return [[
        signature(tools, 'signed', Rect, { V: { Type: 'Sig', Filter: 'Adobe.PPKLite', Contents: string('x') } }),
        signature(tools, 'hidden', Rect, { F: 2 }), signature(tools, 'not on screens', Rect, { F: 32 }),
        signature(tools, 'without room', [0, 0, 0, 0]), signature(tools, 'locked', Rect, { Ff: FLAG.readOnly }),
        tools.widget({ T: string('text'), FT: 'Tx', Rect }),
        tools.widget({ Rect, TU: string('Landlord') }, family),
      ]];
    });
    expect((await formOf(doc)).signatures.map(({ label }) => label)).toEqual(['Landlord']);
  });
});

describe('what lies on top of the pages', () => {
  const note = ({ context }: FormTools, Subtype: string, more: Entries = {}) => context.register(context.obj({ Type: 'Annot', Subtype, Rect: [100, 600, 300, 640], F: 4, ...more } as never) as PDFObject);

  it('is known for the whole document', async () => {
    const seen = async (pages: (tools: FormTools) => ReturnType<typeof note>[][]): Promise<[boolean, boolean]> => {
      const { hasFields, hasNotes } = await formOf(await makeForm(pages));
      return [hasFields, hasNotes];
    };
    expect(await seen(() => [[], []])).toEqual([false, false]);
    expect(await seen((tools) => [[], [tools.widget({ T: string('name'), FT: 'Tx', Rect: [100, 600, 300, 640] })]])).toEqual([true, false]);
    expect(await seen((tools) => [[], [note(tools, 'Stamp')]])).toEqual([false, true]);
    expect(await seen((tools) => [[signature(tools, 's', [100, 600, 300, 640])], [note(tools, 'Ink')]])).toEqual([true, true]);
    // Links, and notes that open a window of their own, are no part of what a page looks like.
    expect(await seen((tools) => [[note(tools, 'Link'), note(tools, 'Text'), note(tools, 'Popup'), note(tools, 'FileAttachment'), note(tools, 'Stamp', { F: 2 })]])).toEqual([false, false]);
  });

  it('comes with what the form works out', async () => {
    const Rect = [100, 600, 300, 640];
    const doc = await makeForm(({ widget }) => [[widget({ T: string('a'), FT: 'Tx', Rect }), widget({ T: string('sum'), FT: 'Tx', Rect, AA: { C: script('AFSimple_Calculate("SUM", new Array("a"));') } })]]);
    expect((await formOf(ordered(doc, 'sum'))).calculations.map(({ field }) => field.name)).toEqual(['sum']);
  });

  it('is nothing in a document without annotations, or with broken ones', async () => {
    const nothing = { calculations: [], signatures: [], hasFields: false, hasNotes: false };
    const plain = await PDFDocument.load(await makeTextPdf({ pages: 2 }));
    expect(await formOf(plain)).toEqual(nothing);
    plain.getPage(0).node.set(PDFName.of('Annots'), plain.context.obj([1, null, { Subtype: 'Widget' }, { Rect: [0, 0, 10, 10] }] as never));
    expect(await formOf(plain)).toEqual(nothing);
  });
});
