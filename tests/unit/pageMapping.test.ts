import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { assembleInPlace, assembleNew } from '../helpers/assemble';
import { writeMetadata } from '../../src/pdf/engines/metadata';
import { redactPdf } from '../../src/pdf/engines/redact';
import { makeTextPdf, source } from '../helpers/fixtures';
import { extractText, pageInfo } from '../helpers/pdfjs';

/** Writes a PDF from object bodies (object 1 is the catalog). */
function rawPdf(objects: Record<number, string>): Uint8Array {
  const offsets = new Map<number, number>();
  let out = '%PDF-1.7\n';
  for (const [n, body] of Object.entries(objects)) {
    offsets.set(Number(n), out.length);
    out += `${n} 0 obj\n${body}\nendobj\n`;
  }
  const size = Math.max(...offsets.keys()) + 1;
  const entries = Array.from({ length: size }, (_, n) => (offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'));
  out += `xref\n0 ${size}\n${entries.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
const text = (s: string) => {
  const data = `BT /F1 14 Tf 20 120 Td (${s}) Tj ET`;
  return `<< /Length ${data.length} >>\nstream\n${data}\nendstream`;
};
const page = (contents: number, type = '/Type /Page', end = '') =>
  `<< ${type} /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} 0 R /Resources << /Font << /F1 9 0 R >> >> ${end}>>`;
const threePages = (second: string) => rawPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>',
  3: page(6),
  4: second,
  5: page(8),
  6: text('One'),
  7: text('Two'),
  8: text('Three'),
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
});

describe('page numbers mean the pages the viewer shows', () => {
  // Viewers accept a page dictionary without /Type; the engine must count it as well.
  const input = threePages(page(7, ''));
  const blank = { title: 'New title', author: '', subject: '', keywords: '', creator: '', producer: '', creationDate: null, modificationDate: null };

  it('extracts the page that was selected when a page has no /Type entry', async () => {
    expect(await extractText(input)).toEqual(['One', 'Two', 'Three']);
    expect(await extractText(await assembleNew([source(input)], [{ source: 0, page: 1 }]))).toEqual(['Two']);
  });

  it('reorders and rotates such files', async () => {
    const plan = [2, 1, 0].map((p) => ({ source: 0, page: p, rotate: 90 }));
    expect(await extractText(await assembleInPlace([source(input)], plan))).toEqual(['Three', 'Two', 'One']);
  });

  it('deletes the page that was marked and keeps the others', async () => {
    expect(await extractText(await assembleInPlace([source(input)], [0, 1].map((p) => ({ source: 0, page: p }))))).toEqual(['One', 'Two']);
  });

  it('redacts the page that was marked and leaves the others alone', async () => {
    const canvas = createCanvas(300, 200);
    const image = { kind: 'png' as const, bytes: new Uint8Array(canvas.encodeSync('png')) };
    const out = await redactPdf(source(input), [{ pageIndex: 1, image, width: 300, height: 200, textItems: [] }], { removeHiddenInformation: false });
    expect(await extractText(out)).toEqual(['One', '', 'Three']);
  });

  it('never returns a different page, or drops content, when one page object is damaged', async () => {
    // A stray bracket in the dictionary of page 2, as in PDF.js’ issue22011.pdf. Refusing the file is fine; a wrong page is not.
    const damaged = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 10 0 R] /Count 4 >>',
      3: page(6),
      4: page(7, '/Type /Page', ') '),
      5: page(8),
      6: text('One'),
      7: text('Two'),
      8: text('Three'),
      9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      10: page(11),
      11: text('Four'),
    });
    const extracted = await assembleNew([source(damaged)], [{ source: 0, page: 2 }]).then(extractText, (err: { code?: string }) => err.code);
    expect([['Three'], 'CORRUPT']).toContainEqual(extracted);
    const edited = await writeMetadata(source(damaged), blank).then((r) => Buffer.from(r.bytes).includes('(Two)'), (err: { code?: string }) => err.code);
    expect([true, 'CORRUPT']).toContain(edited);
  });

  it('keeps the pages below a page tree node without /Type', async () => {
    const below = (contents: number) => page(contents).replace('/Parent 2 0 R', '/Parent 10 0 R');
    const nested = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 3 >>',
      3: page(6),
      4: below(7),
      5: below(8),
      6: text('One'),
      7: text('Two'),
      8: text('Three'),
      9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      10: '<< /Parent 2 0 R /Kids [4 0 R 5 0 R] /Count 2 >>',
    });
    expect(await extractText(nested)).toEqual(['One', 'Two', 'Three']);
    expect(await extractText((await writeMetadata(source(nested), blank)).bytes)).toEqual(['One', 'Two', 'Three']);
  });
});

describe('pages whose /Parent names another page tree node than the one that lists them', () => {
  it('keep the size and rotation that viewers look up through /Parent', async () => {
    const input = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
      4: '<< /Type /Page /Parent 10 0 R /Contents 7 0 R >>',
      7: text('Two'),
      9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      10: '<< /Type /Pages /Kids [4 0 R] /Count 1 /MediaBox [0 0 300 200] /Rotate 90 /Resources << /Font << /F1 9 0 R >> >> >>',
    });
    const shown = [{ width: 200, height: 300, rotation: 90 }];
    expect(await pageInfo(input)).toEqual(shown);
    expect(await pageInfo(await assembleInPlace([source(input)], [{ source: 0, page: 0, rotate: 0 }]))).toEqual(shown);
    expect(await pageInfo(await assembleNew([source(input)], [{ source: 0, page: 0 }]))).toEqual(shown);
  });
});

describe('files that list the same page twice', () => {
  const twice = rawPdf({
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R 4 0 R 3 0 R] /Count 3 >>',
    3: page(6),
    4: page(7),
    6: text('Cover'),
    7: text('Inside'),
    9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  });

  it('can be rotated, reordered and shortened', async () => {
    expect(await extractText(twice)).toEqual(['Cover', 'Inside', 'Cover']);
    const rotated = await assembleInPlace([source(twice)], [{ source: 0, page: 0, rotate: 90 }, { source: 0, page: 1 }, { source: 0, page: 2 }]);
    expect(await extractText(rotated)).toEqual(['Cover', 'Inside', 'Cover']);
    expect((await pageInfo(rotated)).map((p) => p.rotation)).toEqual([90, 0, 0]);
    expect(await extractText(await assembleInPlace([source(twice)], [{ source: 0, page: 1 }, { source: 0, page: 2 }]))).toEqual(['Inside', 'Cover']);
  });
});

describe('redacting a page of a file whose page tree is not in order', () => {
  /** Pages 2 and 3 are in a group of their own. */
  const grouped = (root: string, group: string) => {
    const inGroup = (contents: number) => page(contents).replace('/Parent 2 0 R', '/Parent 10 0 R');
    return rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: `<< /Type /Pages /Kids [3 0 R 10 0 R 12 0 R] ${root} >>`,
      3: page(6),
      4: inGroup(7),
      5: inGroup(8),
      6: text('One'),
      7: text('Two'),
      8: text('Three'),
      9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      10: `<< /Type /Pages /Kids [4 0 R 5 0 R] ${group} >>`,
      11: '<< /Type /Pages /Kids [] /Count 0 >>',
      12: page(13),
      13: text('Four'),
    });
  };
  const image = { kind: 'png' as const, bytes: new Uint8Array(createCanvas(300, 200).encodeSync('png')) };

  it.each([
    ['too few pages in a group', '/Count 4', '/Parent 2 0 R /Count 1'],
    ['too many pages in a group', '/Count 4', '/Parent 2 0 R /Count 9'],
    ['no numbers of pages', '', '/Parent 2 0 R'],
    ['a group that names another one as its parent', '/Count 4', '/Parent 11 0 R /Count 2'],
  ])('replaces that page and no other: %s', async (_, root, group) => {
    const input = grouped(root, group);
    for (const marked of [[0], [1], [2], [3], [1, 2], [0, 3]]) {
      const pages = marked.map((pageIndex) => ({ pageIndex, image, width: 300, height: 200, textItems: [] }));
      const out = await redactPdf(source(input), pages, { removeHiddenInformation: false });
      expect(await extractText(out)).toEqual(['One', 'Two', 'Three', 'Four'].map((word, i) => (marked.includes(i) ? '' : word)));
    }
  });
});

describe('pages added from another file', () => {
  it('do not take over the rotation and crop box of the first file’s page tree', async () => {
    const base = rawPdf({
      1: '<< /Type /Catalog /Pages 2 0 R >>',
      2: '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 200] /CropBox [0 0 200 150] /Rotate 90 >>',
      3: '<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >>',
      6: text('Base'),
      9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    });
    const other = await makeTextPdf({ sizes: [[400, 300]], label: 'Added' });
    const out = await assembleInPlace([source(base), source(other)], [{ source: 0, page: 0 }, { source: 1, page: 0 }]);
    expect(await pageInfo(out)).toEqual([{ width: 150, height: 200, rotation: 90 }, { width: 400, height: 300, rotation: 0 }]);
  });
});
