import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from '@cantoo/pdf-lib';
import type { ShownGlyph } from '@/pdf/text/content';
import { change, openPage, original, pageWith, plain, replace, restyle, retype, texts, type OpenPage } from '../helpers/editing';
import { extractText, renderPage } from '../helpers/pdfjs';
import { drawnFont, helvetica, latin1, rawPdf, subsetFont } from '../helpers/rawPdf';
import { LOREM, textWidth, typeset } from '../helpers/typeset';

const glyphs = (page: OpenPage): ShownGlyph[] => page.content.shows.flatMap((show) => show.glyphs);
/** Where a text stands: position of its first letter. */
function positionOf(page: OpenPage, text: string): [number, number] {
  const all = glyphs(page);
  const at = all.map((g) => g.text ?? '\ufffd').join('').indexOf(text);
  if (at < 0) throw new Error(`"${text}" is not drawn`);
  return [Math.round(all[at]!.x * 100) / 100, Math.round(all[at]!.y * 100) / 100];
}
const stateOf = (page: OpenPage, text: string): OpenPage['content']['shows'][number]['state'] => {
  const all = glyphs(page);
  return all[all.map((g) => g.text ?? '\ufffd').join('').indexOf(text)]!.show.state;
};
const contentOf = (page: OpenPage): string => new TextDecoder('latin1').decode(page.content.page.bytes);

describe('replacing text', () => {
  it('changes the string that draws it, and leaves nothing of the old text behind', async () => {
    const doc = await pageWith('BT /F1 12 Tf 50 700 Td (The quick brown fox) Tj ET');
    const after = await retype(doc, 'quick', 'lazy');
    expect(texts(after)).toEqual(['The lazy brown fox']);
    expect((await extractText(after.bytes))[0]!.replace(/\s+/g, ' ')).toBe('The lazy brown fox');
    expect(glyphs(after).map((g) => g.text).join('')).not.toContain('quick');
    expect(positionOf(after, 'The')).toEqual([50, 700]);
    expect(positionOf(after, 'brown')[0]).toBeCloseTo(50 + textWidth('The lazy ', 12), 1);
  });

  it('keeps the letter distances of text that did not change', async () => {
    const doc = await pageWith('BT /F1 12 Tf 50 700 Td [(T) 80 (o) -20 (day and ) 55 (now)] TJ ET');
    const before = await openPage(doc);
    const after = await retype(doc, 'and', 'or');
    expect(texts(after)).toEqual(['Today or now']);
    const xs = (page: OpenPage, text: string): number[] => {
      const all = glyphs(page);
      const at = all.map((g) => g.text).join('').indexOf(text);
      return all.slice(at, at + text.length).map((g) => g.x - all[at]!.x);
    };
    for (const word of ['Today', 'now']) xs(before, word).forEach((x, i) => expect(xs(after, word)[i]).toBeCloseTo(x, 2));
  });

  it('keeps everything after it in place, however the strings follow each other', async () => {
    const doc = await pageWith("BT /F1 10 Tf 14 TL 50 700 Td (One ) Tj (two ) Tj (three) Tj T* (Second line) Tj (Third line) ' 2 1 (Wide spaced words) \" 0 -30 Td (Last words) Tj ET");
    const before = await openPage(doc);
    const after = await retype(doc, 'two', '22');
    for (const text of ['Second', 'Third', 'Wide', 'spaced', 'Last', 'words']) expect(positionOf(after, text)).toEqual(positionOf(before, text));
    expect(texts(after)).toContain('One 22 three');
    const wide = await retype(doc, 'Wide spaced', 'Broad');
    for (const text of ['Second', 'Third', 'Last']) expect(positionOf(wide, text)).toEqual(positionOf(before, text));
    // The operator that drew "Wide" also set the spacing of what follows.
    expect(stateOf(wide, 'Last')).toMatchObject({ charSpacing: 1, wordSpacing: 2 });
    expect(texts(wide)).toContain('Broad words');
  });

  it('leaves lines where they are that begin with spaces', async () => {
    const title = 'Centred, as it were';
    const doc = await pageWith(`BT /F1 12 Tf 1 0 0 1 72 700 Tm (    Hello there) Tj 1 0 0 1 ${306 - textWidth(title, 12) / 2 - textWidth('  ', 12)} 500 Tm (  ${title}) Tj ET`);
    const before = await openPage(doc);
    const page = await change(doc, ({ infos }) => infos.map((info) => ({ id: info.id, edit: { ...original(info), chars: [...original(info).chars, { text: '!', style: 0 }] } })));
    expect(texts(page)).toEqual(['Hello there!', `${title}!`]);
    expect(page.infos[0]!.lines[0]!.s0).toBeCloseTo(before.infos[0]!.lines[0]!.s0, 2);
    const { s0, s1 } = page.infos[1]!.lines[0]!;
    expect((s0 + s1) / 2).toBeCloseTo(306, 1);
  });

  it('works in turned, scaled and flipped coordinate systems', async () => {
    const doc = await pageWith(
      'q 1 0 0 -1 0 792 cm BT /F1 1 Tf 12 0 0 -12 50 92 Tm (Flipped page) Tj ET Q BT /F1 10 Tf 0 1 -1 0 300 400 Tm (Going up) Tj ET q 0.5 0 0 0.5 0 0 cm BT /F1 24 Tf 80 Tz 200 1000 Td (Half size) Tj ET Q',
    );
    const page = await change(doc, ({ infos }) =>
      [['Flipped', 'Mirrored'], ['Going', 'Climbing'], ['Half', 'Quarter']].map(([from, to]) => {
        const info = infos.find((b) => plain(b.chars).includes(from!))!;
        return { id: info.id, edit: replace(original(info), from!, to!) };
      }),
    );
    expect(texts(page).sort()).toEqual(['Climbing up', 'Mirrored page', 'Quarter size']);
    expect(positionOf(page, 'Mirrored')).toEqual([50, 700]);
    expect(positionOf(page, 'Climbing')).toEqual([300, 400]);
    expect(positionOf(page, 'Quarter')).toEqual([100, 500]);
    expect(positionOf(page, 'size')[0]).toBeCloseTo(100 + textWidth('Quarter ', 12) * 0.8, 1);
    const up = glyphs(page).find((g) => g.text === 'u')!;
    expect([Math.abs(up.dx) < 1e-6, up.dy > 0]).toEqual([true, true]);
  });

  it('wraps a paragraph again and keeps justified lines even', async () => {
    const { content } = typeset(LOREM, { x: 50, y: 700, width: 220, align: 'justify' });
    const after = await retype(await pageWith(content), 'seven wizards', 'a dozen very old wizards');
    const [block] = after.infos;
    expect(texts(after)[0]!.replaceAll('|', ' ')).toBe(LOREM.replace('seven wizards', 'a dozen very old wizards'));
    for (const line of block!.lines.slice(0, -1)) expect(line.s1).toBeCloseTo(270, 0);
    expect(block!.lines.map((line, i) => (i ? Math.round((block!.lines[i - 1]!.t - line.t) * 10) / 10 : 12))).toEqual(block!.lines.map(() => 12));
  });

  it('reads in the right order afterwards', async () => {
    const after = await retype(await pageWith('BT /F1 10 Tf 50 700 Td (The quick brown fox jumps) Tj 0 -14 Td (over the lazy dog) Tj ET'), 'quick', 'kciuq');
    expect((await extractText(after.bytes))[0]!.replace(/\s+/g, ' ')).toBe('The kciuq brown fox jumps over the lazy dog');
  });

  it('leaves a neighbour alone that the same operator draws', async () => {
    const doc = await pageWith('BT /F1 10 Tf 50 700 Td [(Price) -9000 (Amount)] TJ ET');
    const before = await openPage(doc);
    expect(texts(before)).toEqual(['Price', 'Amount']);
    const after = await retype(doc, 'Price', 'Net price');
    expect(texts(after)).toEqual(['Net price', 'Amount']);
    expect(positionOf(after, 'Amount')).toEqual(positionOf(before, 'Amount'));
    const both = await change(doc, ({ infos }) => infos.map((info, i) => ({ id: info.id, edit: replace(original(info), i ? 'Amount' : 'Price', i ? 'Sum' : 'Net') })));
    expect(texts(both)).toEqual(['Net', 'Sum']);
    expect(positionOf(both, 'Sum')).toEqual(positionOf(before, 'Amount'));
  });

  it('drops a hyphen when the divided word is on one line again', async () => {
    const lines = ['The committee has not yet made its recom-', 'mendation about the bridge, and the', 'experts expect that it will take', 'another month.'];
    const after = await retype(await pageWith(lines.map((row, i) => `BT /F1 10 Tf 50 ${700 - i * 12} Td (${row}) Tj ET`).join('\n')), 'has not yet made', 'made');
    expect(texts(after)[0]).toMatch(/^The committee made its recommendation/);
  });
});

/** Scripts like Bengali and Thai consist of them as well. Whoever copies or searches the text gets the letters in the order they are drawn. */
describe('letters with accents that are drawn on their own', () => {
  const drawn = (page: OpenPage): string => glyphs(page).map((g) => g.text).join('');
  const [e, all] = [textWidth('e', 12), textWidth('Un cafe', 12)];
  const shift = (e - 0.333 * 12) / 2;
  const FILES = [
    ['in front of the letter, as TeX does it', '[(Un caf) -111.5 (\\264) 444.5 (e noir)] TJ', 'Un caf´e noir'],
    ['behind the letter', '[(Un cafe) 444.5 (\\264) -111.5 ( noir)] TJ', 'Un cafe´ noir'],
    ['at another height', `(Un cafe) Tj ${all - e + shift} 3 Td (\\264) Tj ${e - shift} -3 Td ( noir) Tj`, 'Un cafe´ noir'],
  ] as const;

  it.each(FILES)('stay with them, %s', async (_, content, order) => {
    const doc = await pageWith(`BT /F1 12 Tf 50 700 Td ${content} ET`);
    const before = await openPage(doc);
    expect([texts(before), drawn(before)]).toEqual([['Un café noir'], order]);
    const offset = (page: OpenPage): number[] => {
      const [letter, accent] = ['e', '´'].map((text) => glyphs(page)[drawn(page).lastIndexOf(text)]!);
      return [accent!.x - letter!.x, accent!.y - letter!.y];
    };
    const moved = await change(doc, ({ infos }) => [{ id: infos[0]!.id, dx: 20, dy: -30 }]);
    expect([texts(moved), drawn(moved)]).toEqual([['Un café noir'], order]);
    const longer = await retype(doc, 'Un', 'Encore un');
    expect([texts(longer), drawn(longer).replace(/ +/g, ' ')]).toEqual([['Encore un café noir'], order.replace('Un', 'Encore un')]);
    for (const page of [moved, longer]) offset(page).forEach((v, i) => expect(v).toBeCloseTo(offset(before)[i]!, 1));
    const larger = await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: restyle(original(infos[0]!), 'Un café noir', { size: 24 }) }]);
    expect([texts(larger), drawn(larger)]).toEqual([['Un café noir'], order]);
    offset(larger).forEach((v, i) => expect(v).toBeCloseTo(2 * offset(before)[i]!, 1));
  });

  it.each(FILES)('have new text behind them, %s', async (_, content, order) => {
    const after = await retype(await pageWith(`BT /F1 12 Tf 50 700 Td ${content} ET`), ' noir', ' au lait');
    expect([texts(after), drawn(after).replace(/ +/g, ' ')]).toEqual([['Un café au lait'], order.replace('noir', 'au lait')]);
  });
});

describe('letters whose mark is in another font', () => {
  // Chrome divides large fonts, so Thai letters and the marks above them come from two.
  const thai = (): Promise<PDFDocument> =>
    rawPdf(async (c) => {
      const letters = await subsetFont(c, 'ab ', { name: 'Letters', reads: { a: '\u0e1b', b: '\u0e19' } });
      const marks = await subsetFont(c, '\u0301', { name: 'Marks', reads: { '\u0301': '\u0e47' }, widths: { '\u0301': 0 } });
      const word = `/L 12 Tf ${letters.encode('a')} Tj /M 12 Tf ${marks.encode('\u0301')} Tj /L 12 Tf ${letters.encode('b ')} Tj`;
      return [{ content: `BT 50 700 Td ${word} ${word} ET`, resources: { Font: { L: letters.ref, M: marks.ref } } }];
    });
  const TEXT = '\u0e1b\u0e47\u0e19 \u0e1b\u0e47\u0e19';
  const drawn = (page: OpenPage): unknown[] =>
    glyphs(page).filter((g) => g.text !== ' ').map((g) => [g.text, g.show.state.font!.font.baseName, Math.round(g.show.size * 10) / 10, g.show.state.fill.css, Math.round((g.x - 50) * 10) / 10]);

  it('are one character', async () => {
    const page = await openPage(await thai());
    expect(texts(page)).toEqual([TEXT]);
    expect(page.infos[0]!.chars.map((char) => char.text)).toEqual(['\u0e1b\u0e47', '\u0e19', ' ', '\u0e1b\u0e47', '\u0e19', ' ']);
  });

  it.each([
    ['colour', { color: '#c81e5a' }, 1],
    ['size', { size: 24 }, 2],
    ['font, which has no such letters,', { font: 'arimo-regular', color: '#c81e5a', size: 18 }, 1.5],
  ] as const)('keep it when they get another %s', async (_, look, grow) => {
    const doc = await thai();
    const before = drawn(await openPage(doc)) as [string, string, number, string, number][];
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), TEXT, look) }]);
    expect(texts(after)).toEqual([TEXT]);
    expect(drawn(after)).toEqual(before.map(([text, font, size, css, x]) => [text, font, size * grow, 'color' in look ? look.color : css, expect.closeTo(x * grow, 0)]));
  });
});

describe('text that runs down the page', () => {
  const mixed = (content: (down: string) => string): Promise<PDFDocument> =>
    rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'Down', { vertical: true });
      return [{ content: `BT /F1 12 Tf 50 700 Td ${content(encode('Down'))} ET`, resources: { Font: { F1: helvetica(c), V: ref } } }];
    });

  it.each(['Across', 'Down', 'behind', 'Next'])('shares a line with other text, and only "%s" moves', async (text) => {
    const doc = await mixed((down) => `(Across) Tj /V 12 Tf ${down} Tj /F1 12 Tf (behind) Tj 0 -90 Td (Next) Tj`);
    const before = await openPage(doc);
    expect(texts(before).sort()).toEqual(['Across', 'Down', 'Next', 'behind']);
    const after = await change(doc, ({ infos }) => [{ id: infos.find((info) => plain(info.chars) === text)!.id, dx: 10, dy: 5 }]);
    for (const other of ['Across', 'Down', 'behind', 'Next']) {
      const [x, y] = positionOf(before, other);
      expect([other, ...positionOf(after, other)]).toEqual([other, ...(other === text ? [x + 10, y + 5] : [x, y]).map((v) => expect.closeTo(v, 1))]);
    }
  });

  it('can be raised', async () => {
    const doc = await mixed((down) => `/V 12 Tf ${down} Tj 30 0 Td 6 Ts ${down} Tj`);
    const before = await openPage(doc);
    const [plainOne, raised] = before.content.shows.map((show) => show.glyphs[0]!) as [ShownGlyph, ShownGlyph];
    expect(raised.y - plainOne.y).toBeCloseTo(6, 2);
    const after = await change(doc, ({ infos }) => infos.map(({ id }) => ({ id, dx: 10 })));
    expect(after.content.shows.map((show) => [show.glyphs[0]!.x, show.glyphs[0]!.y].map((v) => Math.round(v * 10) / 10))).toEqual([plainOne, raised].map(({ x, y }) => [x + 10, y].map((v) => Math.round(v * 10) / 10)));
  });
});

describe('the instructions', () => {
  it('are as short as if the text had been like this from the start', async () => {
    const doc = await pageWith('BT /F1 12 Tf 50 700 Td (Hello) Tj ET');
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: replace(original(info!), 'Hello', 'Good morning') }]);
    expect(contentOf(after).replace(/\s+/g, ' ')).toBe('BT /F1 12 Tf 50 700 Td 1 0 0 1 50 700 Tm [(Good morning)] TJ 1 0 0 1 50 700 Tm [-2278] TJ ET');
  });
});

describe('the rest of the document', () => {
  it('is kept apart from new instructions when nothing separates the old ones', async () => {
    const doc = await pageWith('q 0 0 50 50 re f Q BT/F1 12 Tf 50 700 Td[(Hello)]TJ/B 12 Tf[(World)]TJ ET');
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: replace(replace(original(info!), 'Hello', 'Good'), 'World', 'day') }]);
    // "Td1" would be an unknown instruction for many programs.
    expect(contentOf(after)).not.toMatch(/(Td|Tm|Tf|TJ|BT|ET)[\w.-]/);
    expect(contentOf(after)).not.toMatch(/[\w.](Td|Tm|Tf|TJ|BT|ET)\b/);
  });

  it('stays as it is when pages share their resources and drawings', async () => {
    const doc = await rawPdf((c) => {
      const font = helvetica(c);
      const form = c.register(c.stream(latin1('BT /F1 10 Tf 0 0 Td (Letterhead) Tj ET'), { Type: 'XObject', Subtype: 'Form', BBox: [0, -5, 200, 20], Resources: { Font: { F1: font } } }));
      const resources = { Font: { F1: font }, XObject: { Head: form } };
      const page = { content: 'q 1 0 0 1 50 700 cm /Head Do Q q 1 0 0 1 50 600 cm /Head Do Q', resources };
      return [page, page];
    });
    const after = await change(doc, ({ infos }) => {
      const info = infos.find((b) => b.lines[0]!.t === 600)!;
      return [{ id: info.id, edit: replace(original(info), 'Letterhead', 'New head') }];
    });
    expect(texts(after)).toEqual(['Letterhead', 'New head']);
    expect(texts(await openPage(after.doc, 1))).toEqual(['Letterhead', 'Letterhead']);
  });

  it('is found again in a form inside a form', async () => {
    const doc = await rawPdf((c) => {
      const inner = c.register(c.stream(latin1('BT /F1 10 Tf 5 5 Td (Deep inside) Tj ET'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 20], Resources: { Font: { F1: helvetica(c) } } }));
      const outer = c.register(c.stream(latin1('q 2 0 0 2 10 10 cm /In Do Q'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 400, 400], Resources: { XObject: { In: inner } } }));
      return [{ content: '/Out Do', resources: { XObject: { Out: outer } } }];
    });
    const after = await retype(doc, 'Deep', 'Far');
    expect(texts(after)).toEqual(['Far inside']);
    expect(positionOf(after, 'Far')).toEqual([20, 20]);
  });

  it('keeps colour, size and spacing of what follows', async () => {
    const doc = await pageWith('BT 0 0.5 0 rg /F1 10 Tf 50 700 Td (Green words) Tj 0 -20 Td 1 0 0 rg /B 14 Tf 1 Tc (Red words) Tj 0 -20 Td (Red again) Tj ET 0 0 1 rg 50 600 10 10 re f');
    const before = await openPage(doc);
    const after = await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: restyle(original(infos[0]!), 'words', { color: '#ff00ff', size: 20, font: infos[1]!.styles[0]!.font }) }]);
    expect(stateOf(after, 'Green').fill.css).toBe('#008000');
    expect(stateOf(after, 'words')).toMatchObject({ size: 20, fill: { css: '#ff00ff' } });
    for (const text of ['Red words', 'Red again']) {
      expect(positionOf(after, text)).toEqual(positionOf(before, text));
      expect(stateOf(after, text)).toMatchObject({ size: 14, charSpacing: 1, fill: { css: '#ff0000' } });
      expect(stateOf(after, text).font!.font.baseName).toBe('Helvetica-Bold');
    }
    expect((await renderPage(after.bytes)).pixel(55, 792 - 605)).toEqual([0, 0, 255]);
  });

  it('does not keep the replaced text in hidden places', async () => {
    const doc = await pageWith('/P <</MCID 0 /ActualText (Secret price)>> BDC BT /F1 10 Tf 50 700 Td (Secret price) Tj ET EMC /Span <</ActualText (Other)>> BDC BT /F1 10 Tf 50 600 Td (Other) Tj ET EMC', {
      extra: { PieceInfo: { App: { Private: 'Secret' } } },
    });
    const after = await retype(doc, 'Secret', 'Public');
    expect(contentOf(after)).not.toMatch(/Secret/);
    expect(contentOf(after)).toMatch(/MCID 0/);
    expect(contentOf(after)).toMatch(/ActualText\s*\(Other\)/);
    expect(after.doc.getPage(0).node.has(PDFName.of('PieceInfo'))).toBe(false);
    const streams = after.doc.context.enumerateIndirectObjects().flatMap(([, o]) => (o instanceof PDFRawStream ? [decodePDFRawStream(o).decode()] : []));
    // The old page content is no longer part of the page (saving through the app removes it).
    expect(after.doc.getPage(0).node.get(PDFName.of('Contents'))).toBeInstanceOf(PDFRef);
    expect(streams.length).toBeGreaterThan(0);
  });
});

describe('text that only the file explains', () => {
  // Without a map from codes to letters, only marks in the page say what the glyphs read.
  const unreadable = (content: (encode: (text: string) => string) => string): Promise<PDFDocument> =>
    rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'ABCD-', { toUnicode: false });
      return [{ content: `BT /A 11 Tf 50 700 Td ${content(encode)} ET`, resources: { Font: { A: ref } } }];
    });

  it('stays readable when it moves', async () => {
    const doc = await unreadable((encode) => `/Span <</ActualText (A)>> BDC ${encode('A')} Tj EMC /Span <</ActualText (B)>> BDC ${encode('B')} Tj EMC ${encode('C')} Tj`);
    expect(texts(await openPage(doc))).toEqual(['AB\ufffd']);
    const moved = await change(doc, ({ infos }) => [{ id: infos[0]!.id, dx: 20 }]);
    expect(texts(moved)).toEqual(['AB\ufffd']);
    expect(positionOf(moved, 'B')[0]).toBeCloseTo(50 + 20 + textWidth('A', 11), 1);
  });

  it('stays readable when its neighbours change', async () => {
    const doc = await unreadable((encode) => `/Span <</ActualText (ABCD)>> BDC ${encode('AB')} Tj 0 -100 Td ${encode('CD')} Tj EMC`);
    const after = await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: { ...original(infos[0]!), chars: original(infos[0]!).chars.slice(0, 1) } }]);
    expect(texts(after)).toEqual(['A', 'CD']);
    expect(contentOf(after)).not.toContain('ABCD');
  });
});

describe('clipping', () => {
  it('lets new text out of a box that is too small for it', async () => {
    const doc = await pageWith('q 50 690 45 20 re W n BT /F1 10 Tf 52 700 Td (Short) Tj ET Q BT /F1 10 Tf 50 600 Td (After) Tj ET');
    const before = await openPage(doc);
    const after = await retype(doc, 'Short', 'A much longer text than before');
    expect(texts(after)).toEqual(['A much longer text than before', 'After']);
    for (const glyph of glyphs(after)) {
      const { clip } = glyph.show.state;
      if (clip) expect(clip.box[2]).toBeGreaterThanOrEqual(glyph.x + glyph.width - 0.5);
    }
    expect(positionOf(after, 'After')).toEqual(positionOf(before, 'After'));
    const { pixel } = await renderPage(after.bytes, 1, 2);
    const row = Array.from({ length: 200 }, (_, i) => pixel(120 + i / 4, 792 - 703));
    expect(row.some(([r]) => r < 128)).toBe(true);
  });

  it('does the same when the page itself is clipped, or a form is', async () => {
    const doc = await rawPdf((c) => {
      const font = helvetica(c);
      const form = c.register(c.stream(latin1('BT /F1 10 Tf 2 5 Td (Box) Tj ET'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 30, 20], Resources: { Font: { F1: font } } }));
      return [{ content: '0 500 100 292 re W n 0.5 g q 1 0 0 1 50 700 cm /Fm Do Q BT /F1 10 Tf 50 600 Td (Page) Tj ET', resources: { Font: { F1: font }, XObject: { Fm: form } } }];
    });
    const after = await change(doc, ({ infos }) => infos.map((info) => ({ id: info.id, edit: replace(original(info), plain(info.chars), `${plain(info.chars)} with a lot more text in it`) })));
    expect(texts(after).sort()).toEqual(['Box with a lot more text in it', 'Page with a lot more text in it']);
    for (const text of ['Box', 'Page']) expect(stateOf(after, text).fill.css).toBe('#808080');
    const { pixel } = await renderPage(after.bytes, 1, 2);
    for (const y of [708, 603]) expect(Array.from({ length: 160 }, (_, i) => pixel(120 + i / 4, 792 - y)).some(([r]) => r < 200)).toBe(true);
  });
});

describe('fonts', () => {
  it('writes with the embedded font of the document', async () => {
    const doc = await rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'Invoice Nr.0123456789');
      return [{ content: `BT /F0 11 Tf 50 700 Td ${encode('Invoice Nr. 2024')} Tj ET`, resources: { Font: { F0: ref } } }];
    });
    const after = await retype(doc, '2024', '1973');
    expect(texts(after)).toEqual(['Invoice Nr. 1973']);
    expect(new Set(glyphs(after).map((g) => g.show.state.font!.font.key)).size).toBe(1);
    expect((await extractText(after.bytes))[0]).toContain('1973');
  });

  it('brings a matching font for letters that the document does not have', async () => {
    const doc = await rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'Total');
      return [{ content: `BT /F0 11 Tf 50 700 Td ${encode('Total')} Tj ET`, resources: { Font: { F0: ref } } }];
    });
    const after = await change(doc, ({ infos: [info] }) => {
      const edit = original(info!);
      const styles = [...edit.styles, { ...edit.styles[0]!, base: 0, font: 'arimo-regular' }];
      return [{ id: info!.id, edit: { ...edit, styles, chars: [...edit.chars, ...[...' Ağırlık Đồng Жук'].map((text) => ({ text, style: 1 }))] } }];
    });
    expect(texts(after)).toEqual(['Total Ağırlık Đồng Жук']);
    expect((await extractText(after.bytes))[0]).toContain('Ağırlık Đồng Жук');
    const added = after.content.shows.find((show) => show.state.font!.font.baseName.startsWith('Arimo'))!.state.font!.font;
    expect(added).toMatchObject({ embedded: true, kind: 'composite' });
    const files = after.doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.has(PDFName.of('Length1')));
    // Only the letters that are used.
    expect(Math.max(...files.map(([, o]) => (o as PDFRawStream).getContentsSize()))).toBeLessThan(12_000);
  });

  it('takes missing letters from the same typeface elsewhere on the page', async () => {
    const doc = await rawPdf(async (c) => {
      const [a, b] = [await subsetFont(c, 'Total'), await subsetFont(c, 'Sum of')];
      return [{ content: `BT /A 11 Tf 50 700 Td ${a.encode('Total')} Tj /B 11 Tf 0 -100 Td ${b.encode('Sum of')} Tj ET`, resources: { Font: { A: a.ref, B: b.ref } } }];
    });
    const after = await retype(doc, 'Total', 'Sum oat');
    expect(texts(after)).toEqual(['Sum oat', 'Sum of']);
    expect(new Set(glyphs(after).map((g) => g.show.state.font!.font.baseName))).toEqual(new Set(['LiberationSans']));
  });

  it('looks further when the closest bundled font has no such letter', async () => {
    const doc = await rawPdf(async (c) => {
      const { ref, encode } = await subsetFont(c, 'Total', { file: 'LiberationSans-Bold.ttf', name: 'Cambria-Bold' });
      return [{ content: `BT /A 11 Tf 50 700 Td ${encode('Total')} Tj ET`, resources: { Font: { A: ref } } }];
    });
    const after = await retype(doc, 'Total', 'Tax Ж');
    expect(texts(after)).toEqual(['Tax Ж']);
    const fontOf = (text: string): string => stateOf(after, text).font!.font.baseName;
    expect([fontOf('x'), fontOf('Ж')]).toEqual(['Caladea-Bold', 'Tinos-Bold']);
  });

  it('writes other letters as big as drawn ones', async () => {
    const doc = await rawPdf((c) => [{ content: 'q 0.12 0 0 0.12 0 0 cm BT /T 1 Tf 400 5000 Td (Hello world) Tj ET Q', resources: { Font: { T: drawnFont(c, 'Helo world', 1000 / 12) } } }]);
    const after = await retype(doc, 'world', 'wer Ж');
    expect(texts(after)).toEqual(['Hello wer Ж']);
    const sizeOf = (text: string): number => glyphs(after).find((g) => g.text === text)!.show.size;
    expect(sizeOf('w')).toBeCloseTo(10, 0);
    expect(sizeOf('Ж')).toBeCloseTo(sizeOf('w'), 1);
    expect(positionOf(after, 'e')[0] - positionOf(after, 'H')[0]).toBeCloseTo(textWidth('H', 10), 0);
    expect(positionOf(after, 'Ж')[0]).toBeCloseTo(48 + textWidth('Hello wer ', 10), 0);
  });

  it('uses one bundled font for all pages that need it', async () => {
    const doc = await rawPdf((c) => {
      const resources = { Font: { F1: helvetica(c) } };
      return [1, 2].map((n) => ({ content: `BT /F1 10 Tf 50 700 Td (Page ${n}) Tj ET`, resources }));
    });
    const { FontStore } = await import('@/pdf/text/content');
    const { BundledFonts } = await import('@/pdf/text/bundledFonts');
    const { changePage } = await import('@/pdf/text/rewrite');
    const { loadCMap, loadFontFile } = await import('../helpers/textEngine');
    const bundled = new BundledFonts(loadFontFile);
    const fonts = new FontStore(loadCMap);
    for (const [index, word] of ['Привет', 'мир'].entries()) {
      const { infos } = await openPage(doc, index);
      const edit = restyle(original(infos[0]!), 'Page', { font: 'tinos-bold' });
      const style = edit.styles.length - 1;
      await changePage(doc, index, { blocks: [{ id: infos[0]!.id, edit: { ...edit, chars: [...word].map((text) => ({ text, style })) } }] }, fonts, bundled);
    }
    bundled.finish(doc);
    const saved = await PDFDocument.load(await doc.save());
    expect(texts(await openPage(saved, 0))).toEqual(['Привет']);
    expect(texts(await openPage(saved, 1))).toEqual(['мир']);
    const embedded = saved.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.has(PDFName.of('Length1')));
    expect(embedded).toHaveLength(1);
  });

  it('makes text bold and slanted without another font', async () => {
    const doc = await pageWith('BT /F1 20 Tf 50 700 Td (Plain and strong) Tj ET');
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), 'strong', { heavy: true, slant: 0.2 }) }]);
    expect(stateOf(after, 'strong')).toMatchObject({ render: 2 });
    expect(after.infos[0]!.styles.map((s) => [!!s.heavy, Math.round(s.slant * 10) / 10])).toEqual([[false, 0], [true, 0.2]]);
    const back = await change(after.doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), 'strong', { heavy: false, slant: 0 }) }]);
    expect(back.infos[0]!.styles.every((s) => !s.heavy && Math.abs(s.slant) < 0.01)).toBe(true);
  });
});

describe('looks', () => {
  it('moves underlines with their text, and draws new ones', async () => {
    const width = textWidth('important', 10);
    const x = 50 + textWidth('An ', 10);
    const doc = await pageWith(`BT /F1 10 Tf 50 700 Td (An important note) Tj ET ${x} 698 ${width} 0.6 re f`);
    const longer = await retype(doc, 'An', 'One very');
    const rules = longer.content.rules;
    expect(rules).toHaveLength(1);
    expect(rules[0]!.box[0]).toBeCloseTo(50 + textWidth('One very ', 10), 0);
    expect(rules[0]!.box[2] - rules[0]!.box[0]).toBeCloseTo(width, 0);
    expect(longer.infos[0]!.styles.filter((s) => s.underline)).toHaveLength(1);

    const plainText = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), 'important', { underline: undefined }) }]);
    expect(plainText.content.rules).toHaveLength(0);
    const struck = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), 'note', { strike: { offset: 2.8, thickness: 0.6, color: '#ff0000' } }) }]);
    expect(struck.content.rules.map((rule) => rule.css).sort()).toEqual(['#000000', '#ff0000']);
  });

  it('keeps letters that are printed twice to look bold', async () => {
    const doc = await pageWith('BT /F1 10 Tf 50 700 Td (Bold title) Tj ET BT /F1 10 Tf 50.3 700 Td (Bold title) Tj ET');
    const after = await retype(doc, 'Bold', 'Big');
    expect(texts(after)).toEqual(['Big title']);
    expect(after.infos[0]!.styles).toHaveLength(1);
    expect(after.blocks[0]!.lines[0]!.chars.filter((c) => c.text !== ' ').every((c) => c.glyphs.length === 2)).toBe(true);
  });

  it('keeps raised letters raised', async () => {
    const doc = await pageWith('BT /F1 10 Tf 50 700 Td (See note) Tj 5 Ts /F1 6 Tf (12) Tj 0 Ts /F1 10 Tf ( below) Tj ET');
    const after = await retype(doc, 'See', 'Read the');
    expect(texts(after)).toEqual(['Read the note12 below']);
    expect(positionOf(after, '12')[1]).toBe(705);
    const typed = await retype(doc, '12', '345');
    expect(texts(typed)).toEqual(['See note345 below']);
    expect(positionOf(typed, '345')[1]).toBe(705);
    expect(positionOf(typed, 'below')[1]).toBe(700);
  });

  it('changes the opacity of some words only', async () => {
    const doc = await pageWith('BT /F1 10 Tf 50 700 Td (Solid and faint) Tj 0 -20 Td (Solid too) Tj ET');
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, edit: restyle(original(info!), 'faint', { opacity: 0.3 }) }]);
    expect([stateOf(after, 'Solid').fillAlpha, stateOf(after, 'faint').fillAlpha, stateOf(after, 'Solid too').fillAlpha]).toEqual([1, 0.3, 1]);
  });
});

describe('moving and deleting', () => {
  it('moves a paragraph with everything that belongs to it', async () => {
    const { content } = typeset(LOREM, { x: 50, y: 700, width: 220 });
    const doc = await pageWith(`${content}\n50 698 80 0.5 re f BT /F1 10 Tf 50 100 Td (Stays) Tj ET`);
    const before = await openPage(doc);
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, dx: 30.5, dy: -40 }]);
    const moved = after.infos.find((b) => b.lines.length > 1)!;
    expect(moved.lines.map((l) => [l.s0, l.t])).toEqual(before.infos[0]!.lines.map((l) => [expect.closeTo(l.s0 + 30.5, 1), expect.closeTo(l.t - 40, 1)]));
    expect(after.content.rules[0]!.box[0]).toBeCloseTo(80.5, 1);
    expect(after.content.rules[0]!.box[1]).toBeCloseTo(658, 1);
    expect(positionOf(after, 'Stays')).toEqual([50, 100]);
  });

  it('deletes text and its underline', async () => {
    const doc = await pageWith(`BT /F1 10 Tf 50 700 Td (Delete me) Tj ( now) Tj 0 -20 Td (Keep me) Tj ET 50 698 ${textWidth('Delete me now', 10)} 0.6 re f`);
    const after = await change(doc, ({ infos: [info] }) => [{ id: info!.id, deleted: true }]);
    expect(texts(after)).toEqual(['Keep me']);
    expect(positionOf(after, 'Keep')).toEqual([50, 680]);
    expect(after.content.rules).toHaveLength(0);
  });

  it('takes links along', async () => {
    const doc = await rawPdf((c) => {
      const link = (rect: number[]) => c.register(c.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0] }));
      const x = 50 + textWidth('Visit ', 10);
      return [{
        content: 'BT /F1 10 Tf 50 700 Td (Visit our site today) Tj 0 -50 Td (Another link) Tj ET', resources: { Font: { F1: helvetica(c) } },
        extra: { Annots: c.obj([link([x, 698, x + textWidth('our site', 10), 708]), link([50, 648, 110, 658])]) },
      }];
    });
    const rects = (page: OpenPage): number[][] => {
      const annots = page.doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
      return annots ? annots.asArray().map((a) => (page.doc.context.lookup(a) as unknown as { lookup(n: PDFName): PDFArray }).lookup(PDFName.of('Rect')).asArray().map((n) => Math.round(Number(String(n))))) : [];
    };
    const shift = textWidth('Please visit ', 10) - textWidth('Visit ', 10);
    const after = await retype(doc, 'Visit', 'Please visit');
    const x = 50 + textWidth('Visit ', 10);
    expect(rects(after)[0]).toEqual([Math.round(x + shift), 698, Math.round(x + shift + textWidth('our site', 10)), 708]);
    expect(rects(after)[1]).toEqual([50, 648, 110, 658]);
    const gone = await retype(doc, 'our site ', '');
    expect(rects(gone)).toEqual([[50, 648, 110, 658]]);
  });
});
