import { describe, expect, it } from 'vitest';
import { PDFString, type PDFDocument } from '@cantoo/pdf-lib';
import { describeBlock } from '@/pdf/text/describe';
import { layoutText } from '@/pdf/text/layout';
import { isTight } from '@/pdf/text/wordBreaks';
import { change, openPage, original, plain, replace, texts } from '../helpers/editing';
import { helvetica, rawPdf } from '../helpers/rawPdf';
import { readContent } from '../helpers/textEngine';
import { LOREM, typeset } from '../helpers/typeset';

/** Lines of which the last word is divided. */
const DIVIDED = ['The committee has not yet made its recom-', 'mendation about the bridge, and its mem-', 'bers expect that the long discus-', 'sions will take another month or more.'];

/** What becomes of `first` and `next`, when a line ends between them on a page with more text. */
async function across(first: string, next: string, { others = DIVIDED, more = '', end = 'hyphen' }: { others?: string[]; more?: string; end?: string } = {}): Promise<string> {
  const rows = [`Here is a line of a paragraph with ${first}`, `${next} and with some more words behind it`, 'that end in the third line.'];
  const draw = (lines: string[], top: number): string[] => lines.map((line, i) => `BT /F1 10 Tf 50 ${top - i * 12} Td (${line}) Tj ET`);
  const doc = await rawPdf((c) => [{ content: [...draw(rows, 740), ...draw(others, 660), typeset(more, { x: 50, y: 560, width: 240 }).content].join('\n'), resources: { Font: { F1: helvetica(c) } } }]);
  const blocks = layoutText(await readContent(doc), [0, 0, 612, 792]);
  const [block] = blocks.filter(({ lines }) => lines[0]!.t > 730);
  expect(block!.lines.map(({ end }) => end)).toEqual([end, 'wrap', 'break']);
  const text = plain(describeBlock(block!).chars);
  return text.slice('Here is a line of a paragraph with '.length, text.indexOf(' and with'));
}
const NOTHING_DIVIDED = typeset(LOREM.repeat(4), { x: 0, y: 0, width: 240 }).lines;

describe('a hyphen at the end of a line', () => {
  it.each([['re-', 'turn'], ['ex-', 'pensive'], ['state-', 'ment'], ['high-', 'er'], ['real-', 'ly'], ['multi-', 'ple'], ['so-', 'cial'], ['elabo-', 'rate'], ['LO-', 'CATION']])('goes when a divided word is joined: %s%s', async (first, next) => {
    expect(await across(first, next)).toBe(`${first.slice(0, -1)}\u00ad${next}`);
  });

  it.each([['English-', 'to-German'], ['state-of-the-', 'art'], ['cloud-', 'based'], ['well-', 'known'], ['so-', 'called'], ['three-', 'dimensional'], ['e-', 'mail'], ['CO2-', 'neutral'], ['FDA-', 'approved'], ['Jean-', 'Pierre']])('stays in a word that has one of its own: %s%s', async (first, next) => {
    expect(await across(first, next)).toBe(first + next);
  });

  it('stays in addresses and names of files', async () => {
    for (const [first, next] of [['https://example.com/storage-', 'scale'], ['www.example.com/a-', 'guide'], ['my_holiday-', 'pictures'], ['annual-', 'report.pdf']] as const) expect(await across(first, next)).toBe(first + next);
  });

  it('is judged by how the page writes the word elsewhere', async () => {
    expect(await across('data-', 'base', { others: NOTHING_DIVIDED, more: 'This database is new.' })).toBe('data\u00adbase');
    expect(await across('data-', 'base', { more: 'This data-base is new.' })).toBe('data-base');
    expect(await across('imple-', 'mented', { others: NOTHING_DIVIDED, more: 'The implementation is new.' })).toBe('imple\u00admented');
    expect(await across('task-', 'sharing', { more: 'They also tried task-shifting for a year.' })).toBe('task-sharing');
    expect(await across('mood-', 'altering', { more: 'It is a mind-altering experience.' })).toBe('mood-altering');
  });

  it('stays, with a space behind it, where it stands for the rest of a word', async () => {
    expect(await across('short-', 'and long-term', { end: 'wrap' })).toBe('short- and long-term');
    expect(await across('Vor-', 'und Nachname', { end: 'wrap' })).toBe('Vor- und Nachname');
    expect(await across('rock-', 'and-roll')).toBe('rock-and-roll');
  });

  it('stays on a page that divides no words', async () => {
    expect(await across('paddle-', 'shaped', { others: NOTHING_DIVIDED })).toBe('paddle-shaped');
    expect(await across('squeeze-', 'back', { others: NOTHING_DIVIDED })).toBe('squeeze-back');
  });
});

describe('two lines of a paragraph', () => {
  const tight = (...pairs: string[]): boolean[] => pairs.map((pair) => isTight(...(pair.split('|') as [string, string])));
  const all = (value: boolean, { length }: unknown[]): boolean[] => new Array<boolean>(length).fill(value);

  it.each([
    ['numbers and names with a hyphen', ['the tokenizer of GPT-|2 is', '64-bit IEEE-|754 numbers', 'growth in 2026-|2027.', 'COVID-|19', 'of R-|CNN', 'call 855 781\u2010|4082']],
    ['dashes without spaces', ['pp. 280\u2013|296, 2006.', 'the cost\u2013|effectiveness of', 'start a revolution\u2014|start up a new one', 'he called it \u201cnew\u201d\u2014|(and old)']],
    ['slashes', ['HBV and/|or HCV', 'sofosbuvir/|daclatasvir (400 mg)', 'https://github.com/openai/|whisper.', 'doi: 10.1038/|s41586-020']],
    ['addresses', ['go to www.irs.|gov/pub and', 'see https:|//example.com/a', 'license (https://|creativecommons.org/licenses/by/4.0/)', 'https://doi.org/10.|5281/zenodo.35', 'http://example.com:|8080/a', '(https://github.c|om/mozilla/pdf.js)', 'https://example.com/a?b=1&|c=2', 'https://github.com|/mozilla/pdf.js', 'https://example.com/a/00|003/eng.htm,']],
    ['scripts without spaces', ['数字技术|内核', '地理、|こと', '，|但其', '(14|万記事)', '用Python|语言', 'ภาษา|ไทย']],
  ])('belong together without a space: %s', (_name, pairs) => {
    expect(tight(...pairs)).toEqual(all(true, pairs));
  });

  it.each([
    ['words', ['one line|and the next', 'the end.|The next', 'a, b,|c', 'word|(and more)']],
    ['dashes with spaces', ['one thing \u2013|and another', 'I know\u2014 |but still', 'Total -|50', '-----------|# Links']],
    ['hyphens that stand for a word', ['short-|and long-term', 'two-|to three-year-olds', 'Vor-|und Nachname']],
    ['words after an address', ['see www.irs.gov.|Technical', 'https://example.com/|for more', 'www.irs.gov|to learn', 'www.irs.gov|and/or', 'https://a.org/b|https://c.org/d', 'https://a.org/b|me@c.org', 'https://a.org/b|12/31/2024', 'go to https://a.org/b,|2021']],
    ['scripts with spaces', ['한국어|문장', 'ภาษา |ไทย', '用 Python|语言']],
  ])('have a space between them: %s', (_name, pairs) => {
    expect(tight(...pairs)).toEqual(all(false, pairs));
  });
});

/** A paragraph in a font that is not in the file, as Chinese and Japanese files have them. */
const chinese = (lines: string[]): Promise<PDFDocument> =>
  rawPdf((c) => {
    const parts = c.register(c.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'STSong-Light', DW: 1000, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 2 } }));
    const font = c.register(c.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'STSong-Light', Encoding: 'UniGB-UCS2-H', DescendantFonts: [parts] }));
    const hex = (text: string): string => Array.from(text, (char) => char.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    return [{ content: lines.map((line, i) => `BT /F1 10 Tf 50 ${700 - i * 15} Td <${hex(line)}> Tj ET`).join('\n'), resources: { Font: { F1: font } } }];
  });

describe('a Chinese paragraph', () => {
  it('goes on where punctuation must not start a line', async () => {
    // There is room for one more letter, but not for the comma that has to stay with it.
    const lines = ['数字交互时代，数字产品呈现出跃迁式成长特征，但其概', '念，成长活力难以持续，需要进一步探讨其技术内核与内容', '（创新）的共同演化过程。'];
    expect(texts(await openPage(await chinese(lines)))).toEqual([lines.join('|')]);
  });

  const TEXT = '数字交互时代，数字产品呈现出跃迁式成长特征，但其概念内涵不甚清晰，成长活力难以持续，需要进一步探讨其技术内核与内容创新的共同演化过程。';
  const LINES = TEXT.match(/.{1,24}/gu)!;

  it('ends where the next point of a list starts', async () => {
    const points = ['（一）对本项目学校目前的管理需求阐述全面、深入；', '（二）对学校面临的管理难点理解充分、分析透彻深入；', '3、对项目技术解决方案选择的合理性、实用性和先进性；', '4、分析具体完整的得二十分。', '①未提供的不得分，满分为三十分。'];
    expect(texts(await openPage(await chinese(points)))).toEqual(points);
  });

  it('gets no spaces where its lines ended', async () => {
    const doc = await chinese(LINES);
    const page = await openPage(doc);
    expect(texts(page)).toEqual([LINES.join('|')]);
    const text = (await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: replace(original(infos[0]!), '数字交互时代，', '') }]));
    expect(texts(text).join('').replaceAll('|', '')).toBe(LINES.join('').slice(7));
  });

  it('still fills its column when a comma leaves a line one letter short', async () => {
    const doc = await chinese(LINES);
    const before = (await openPage(doc)).infos[0]!;
    expect([before.align, before.left, before.right]).toEqual(['justify', 50, 290]);
    // The comma behind 特征 would start the second line, so the letter before it goes there as well.
    const after = (await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: replace(original(infos[0]!), '数字', '数字技术与') }])).infos[0]!;
    expect(after.lines.map(({ from, to }) => to - from)).toEqual([23, 24, 23]);
    after.chars.slice(0, 23).forEach((char, i) => expect(char.s).toBeCloseTo(50 + (i * (240 - 10)) / 22, 1));
    expect(after.lines.map(({ s1 }) => Math.round(s1))).toEqual([290, 290, 280]);
  });

  it('gets none from files that end their lines with a space', async () => {
    const doc = await chinese(LINES.map((line) => `${line} `));
    expect(plain((await openPage(doc)).infos[0]!.chars).trimEnd()).toBe(TEXT);
    const wider = await change(doc, ({ infos }) => [{ id: infos[0]!.id, edit: { ...original(infos[0]!), right: 400 } }]);
    expect(texts(wider)).toEqual([TEXT.match(/.{1,35}/gu)!.join('|')]);
  });
});
