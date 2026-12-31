/** Bookmarks go with the pages they lead to, into files that are merged, extracted or split. */
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString } from '@cantoo/pdf-lib';
import { describe, expect, it } from 'vitest';
import { savePdf } from '@/pdf/engines/load';
import { assembleInPlace, assembleNew, splitDocument, type PagePlanItem } from '../helpers/assemble';
import { fileWith, marksIn, outline } from '../helpers/bookmarks';
import { source } from '../helpers/fixtures';
import { openWithPdfjs } from '../helpers/pdfjs';

const N = (key: string): PDFName => PDFName.of(key);

const all = (sourceIndex: number, count: number): PagePlanItem[] => Array.from({ length: count }, (_, page) => ({ source: sourceIndex, page }));
const report = (): Promise<Uint8Array> => fileWith(3, [['Intro', 0], ['Part', 1, [['Detail', 2]]]]);

describe('bookmarks of merged files', () => {
  it('come one after the other', async () => {
    const sources = [source(await report()), source(await fileWith(1, [])), source(await fileWith(2, [['Start', 1]]))];
    expect(await marksIn(await assembleNew(sources, [...all(0, 3), ...all(1, 1), ...all(2, 2)]))).toEqual([['Intro', 0], ['Part', 1, [['Detail', 2]]], ['Start', 5]]);
  });

  it('can stand below a bookmark for each file', async () => {
    const sources = [source(await report()), source(await fileWith(1, []))];
    const out = await assembleNew(sources, [...all(0, 3), ...all(1, 1)], undefined, { titles: ['Bericht für Žofie', 'Cover'] });
    expect(await marksIn(out)).toEqual([['Bericht für Žofie', 0, [['Intro', 0], ['Part', 1, [['Detail', 2]]]]], ['Cover', 3]]);
    // Those of the file are closed, so that the files are seen first.
    expect((await outline(out)).map(({ count }) => count)).toEqual([-3, undefined]);
  });

  it('keep how they look, where on the page they lead, and web addresses', async () => {
    const file = await fileWith(2, [
      ['Closed', undefined, [['a', 0], ['b', 1]], { Count: -2, F: 2, C: [1, 0, 0] }],
      ['Open', 1, [['c', 1]]],
      ['Web', undefined, [], { A: { S: 'URI', URI: PDFString.of('https://example.com/') } }],
      ['Jump', undefined, [], { A: { S: 'GoTo', D: PDFString.of('there') } }],
      ['Script', undefined, [], { A: { S: 'JavaScript', JS: PDFString.of('this.getField("a")') } }],
      ['Unknown', 0, [['d', 0]], { Count: 0 }],
    ], (doc) => doc.catalog.set(N('Names'), doc.context.obj({ Dests: { Names: [PDFString.of('there'), [doc.getPage(1).ref, 'FitH', 99]] } } as never)));
    const out = await assembleNew([source(await fileWith(1, [])), source(file)], [...all(0, 1), ...all(1, 2)]);
    expect(await marksIn(out)).toEqual([['Closed', null, [['a', 1], ['b', 2]]], ['Open', 2, [['c', 2]]], ['Web', 'https://example.com/'], ['Jump', 2], ['Script', null], ['Unknown', 1, [['d', 1]]]]);
    expect(new TextDecoder('latin1').decode(await savePdf(await PDFDocument.load(out)))).not.toContain('getField');
    const [closed, open, , jump, , unknown] = await outline(out);
    expect([closed!.bold, [...closed!.color], closed!.count, open!.count]).toEqual([true, [255, 0, 0], -2, 1]);
    // Viewers decide for themselves where a file doesn't say whether a list is open.
    expect(unknown!.count).toBeUndefined();
    expect((open!.dest as unknown[]).slice(1)).toEqual([{ name: 'XYZ' }, 20, 250, 0]);
    expect((jump!.dest as unknown[]).slice(1)).toEqual([{ name: 'FitH' }, 99]);
  });
});

describe('bookmarks of pages that are taken out', () => {
  it('are those that lead to them, with the headings above', async () => {
    const file = await fileWith(4, [['Intro', 0], ['Part', 1, [['Detail', 2], ['Secret', 3]]], ['End', 3], ['Web', undefined, [], { A: { S: 'URI', URI: PDFString.of('https://example.com/') } }]]);
    const out = await assembleNew([source(file)], [{ source: 0, page: 2 }]);
    expect(await marksIn(out)).toEqual([['Part', null, [['Detail', 0]]]]);
    expect((await PDFDocument.load(out)).context.enumerateIndirectObjects().some(([, object]) => /Secret|End/.test(object instanceof PDFDict ? textIn(object) : ''))).toBe(false);
  });

  it('are in each part of a split file', async () => {
    const parts = await splitDocument(source(await report()), [[0], [1, 2]], ['1.pdf', '2.pdf']);
    expect(await Promise.all(parts.map(({ bytes }) => marksIn(bytes)))).toEqual([[['Intro', 0]], [['Part', 0, [['Detail', 1]]]]]);
  });

  it('are none when none leads there', async () => {
    const doc = await PDFDocument.load(await assembleNew([source(await fileWith(2, [['End', 1]]))], [{ source: 0, page: 0 }]));
    expect(doc.catalog.has(N('Outlines'))).toBe(false);
  });
});

describe('bookmarks in Organize', () => {
  it('are those of the first file, then those of the others', async () => {
    const out = await assembleInPlace([source(await report()), source(await fileWith(2, [['Start', 0], ['More', 1]]))], [{ source: 1, page: 1 }, ...all(0, 3)]);
    expect(await marksIn(out)).toEqual([['Intro', 1], ['Part', 2, [['Detail', 3]]], ['More', 0]]);
    const root = (await PDFDocument.load(out)).catalog.lookup(N('Outlines'), PDFDict);
    // All that shows when the list is opened: four, with the one below "Part".
    expect(root.lookup(N('Count'), PDFNumber).asNumber()).toBe(4);
  });

  it('are added to a first file that has none', async () => {
    expect(await marksIn(await assembleInPlace([source(await fileWith(1, [])), source(await report())], [...all(0, 1), ...all(1, 3)]))).toEqual([['Intro', 1], ['Part', 2, [['Detail', 3]]]]);
  });

  it('lead to the first of pages that are the same', async () => {
    const plan = [{ source: 0, page: 0 }, { source: 1, page: 1 }, { source: 1, page: 1 }];
    expect(await marksIn(await assembleInPlace([source(await fileWith(1, [])), source(await report())], plan))).toEqual([['Part', 1]]);
  });
});

describe('when pages move within a file', () => {
  const moved = (bytes: Uint8Array, order: number[]): Promise<Uint8Array> => assembleInPlace([source(bytes)], order.map((page) => ({ source: 0, page })));
  const byNumber = (page: number): Record<string, unknown> => ({ Dest: [page, 'XYZ', 0, 300, 0] });

  it('bookmarks that give a page by its number follow the page', async () => {
    const file = await fileWith(3, [['First', undefined, [], byNumber(0)], ['Second', undefined, [], { A: { S: 'GoTo', D: byNumber(1).Dest } }], ['Third', undefined, [], byNumber(2)], ['None', undefined, [], byNumber(9)]]);
    expect((await marksIn(await moved(file, [2, 0, 1]))).slice(0, 3)).toEqual([['First', 1], ['Second', 2], ['Third', 0]]);
    expect((await marksIn(await moved(file, [2, 1]))).slice(0, 2)).toEqual([['Second', 1], ['Third', 0]]);
    // Into another file as well.
    expect((await marksIn(await assembleNew([source(await fileWith(1, [])), source(file)], [...all(0, 1), ...all(1, 3)]))).slice(0, 3)).toEqual([['First', 1], ['Second', 2], ['Third', 3]]);
  });

  const opensAt = async (bytes: Uint8Array): Promise<unknown[]> => {
    const doc = await openWithPdfjs(bytes);
    const [page, ...place] = ((await doc.getOpenAction()) as unknown as Map<string, [never, ...unknown[]]>).get('dest')!;
    return [await doc.getPageIndex(page), ...place];
  };
  const opening = (page: number, isAction = false): Promise<Uint8Array> =>
    fileWith(3, [], (doc) => {
      const dest = [doc.getPage(page).ref, 'XYZ', null, null, 1.5];
      doc.catalog.set(N('OpenAction'), doc.context.obj((isAction ? { S: 'GoTo', D: dest } : dest) as never));
    });

  it('a file that opens at its first page still does', async () => {
    expect(await opensAt(await moved(await opening(0), [2, 0, 1]))).toEqual([0, { name: 'XYZ' }, null, null, 1.5]);
    expect(await opensAt(await moved(await opening(0, true), [1, 2]))).toEqual([0, { name: 'XYZ' }, null, null, 1.5]);
  });

  it('a file that opens at another page follows that page', async () => {
    expect(await opensAt(await moved(await opening(1), [2, 0, 1]))).toEqual([2, { name: 'XYZ' }, null, null, 1.5]);
  });
});

it('damaged lists of bookmarks come to an end', async () => {
  const file = await fileWith(2, [['One', 0], ['Two', 1, [['Three', 1]]]], (doc, items) => {
    const at = (title: string): PDFDict => doc.context.lookup(items.get(title)!, PDFDict);
    at('Two').set(N('Next'), items.get('One')!);
    at('Three').set(N('First'), items.get('Two')!);
  });
  for (const assemble of [assembleNew, assembleInPlace]) {
    const marks = await marksIn(await assemble([source(await fileWith(1, [])), source(file)], [...all(0, 1), ...all(1, 2)]));
    expect(marks.map(([title, page]) => [title, page])).toEqual([['One', 1], ['Two', 2]]);
  }
});

/** The texts in a dictionary. */
const textIn = (dict: PDFDict): string => dict.values().map((value) => (value instanceof PDFHexString || value instanceof PDFString ? value.decodeText() : '')).join(' ');
