import { brotliCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { redactPdf, type RedactedPageInput } from '../../src/pdf/engines/redact';
import { makeJpeg, source } from '../helpers/fixtures';
import { objectPdf, plainText, stream } from '../helpers/objectPdf';
import { renderPage } from '../helpers/pdfjs';

/** The whole first page is redacted: a black picture without text takes its place. */
const blackFirstPage = (): RedactedPageInput[] => [
  { pageIndex: 0, image: { kind: 'jpeg', bytes: makeJpeg(60, 40, 80, (ctx) => ctx.fillRect(0, 0, 60, 40)) }, width: 300, height: 200, textItems: [] },
];
const redactFirstPage = (input: Uint8Array, removeHiddenInformation = false) => redactPdf(source(input), blackFirstPage(), { removeHiddenInformation });

const page = (contents: number, resources: string, extra = '') => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} 0 R ${resources} ${extra} >>`;
const picture = (data: string) => stream(data, `/Type /XObject /Subtype /Image /Width ${data.length} /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray`);
const FORM = '/Type /XObject /Subtype /Form /BBox [0 0 300 200]';
const form = (content: string, extra = '') => stream(content, `${FORM} ${extra}`);
/** Compressed in a way that viewers can read and the library can't. */
const brotli = (data: string, dict = '') => stream(brotliCompressSync(Buffer.from(data, 'latin1')).toString('latin1'), `/Filter /BrotliDecode ${dict}`);

/** The first page draws a picture and a form; `Shared` lists them together with what the second page draws. */
const base = {
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  3: page(5, '/Resources 7 0 R'),
  4: page(6, '/Resources << /Font << /F1 9 0 R >> >>'),
  5: stream('q 200 0 0 100 50 50 cm /Photo Do Q /Letter Do'),
  6: stream('BT /F1 14 Tf 20 160 Td (Public page) Tj ET'),
  7: '<< /Font << /F1 9 0 R >> /XObject << /Photo 10 0 R /Letter 11 0 R >> >>',
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  10: picture('SECRET-PICTURE'),
  11: form('BT /F1 14 Tf 20 100 Td (SECRET-LETTER) Tj ET', '/Resources << /Font << /F1 9 0 R >> >>'),
};
const shared = '/Resources 7 0 R';

describe('pictures and forms of a redacted page are gone from the file', () => {
  const files: Record<string, Record<number, string>> = {
    'all pages share one list of resources': { ...base, 4: page(6, shared) },
    'the page tree holds the resources of all pages': { ...base, 2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /Resources 7 0 R >>', 3: page(5, ''), 4: page(6, '') },
    'a form on another page lists them': { ...base, 4: page(6, '/Resources << /XObject << /Header 12 0 R >> >>'), 6: stream('/Header Do'), 12: form('BT /F1 14 Tf 20 160 Td (Public page) Tj ET', shared) },
    'a form field on another page lists them': {
      ...base,
      1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [13 0 R] /DR 7 0 R /DA (/F1 0 Tf 0 g) >> >>',
      4: page(6, '/Resources << /Font << /F1 9 0 R >> >>', '/Annots [13 0 R]'),
      13: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Alice) /Rect [20 100 120 120] /P 4 0 R /AP << /N 14 0 R >> >>',
      14: stream('/Tx BMC BT /F1 12 Tf 2 5 Td (Alice) Tj ET EMC', `/Type /XObject /Subtype /Form /BBox [0 0 100 20] ${shared}`),
    },
    'a pattern and a drawn font on another page list them': {
      ...base,
      4: page(6, '/Resources << /Pattern << /P1 15 0 R >> /Font << /F2 16 0 R >> >>'),
      6: stream('/Pattern cs /P1 scn 0 0 100 100 re f BT /F2 20 Tf 120 50 Td (aa) Tj ET'),
      15: stream('1 0 0 rg 0 0 5 5 re f', `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 ${shared}`),
      16: `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /CharProcs << /box 17 0 R >> /Encoding << /Differences [97 /box] >> /FirstChar 97 /LastChar 97 /Widths [1] ${shared} >>`,
      17: stream('1 0 d0 0 0 0.8 0.8 re f'),
    },
    'the instructions of another page have gaps': { ...base, 4: page(6, shared).replace('6 0 R', '[null << >> 6 0 R]') },
    'a comment and a form field on another page belong to some of theirs': {
      ...base,
      1: '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [15 0 R] >> >>',
      3: page(5, '/Resources 7 0 R', '/Annots [13 0 R 16 0 R]'),
      4: page(6, '/Resources << /Font << /F1 9 0 R >> >>', '/Annots [14 0 R 17 0 R]'),
      13: '<< /Type /Annot /Subtype /Square /Rect [10 10 30 30] /Contents (SECRET-LETTER) /P 3 0 R /AP << /N 11 0 R >> >>',
      14: '<< /Type /Annot /Subtype /Square /Rect [10 50 30 70] /Contents (A reply) /IRT 13 0 R /P 4 0 R /AP << /N 18 0 R >> >>',
      15: '<< /FT /Btn /Ff 32768 /T (choice) /V /Off /Kids [16 0 R 17 0 R] >>',
      16: '<< /Type /Annot /Subtype /Widget /Parent 15 0 R /Rect [50 10 70 30] /TU (SECRET-LETTER) /P 3 0 R /AS /Off /AP << /N << /One 11 0 R >> >> >>',
      17: '<< /Type /Annot /Subtype /Widget /Parent 15 0 R /Rect [50 50 70 70] /P 4 0 R /AS /Off /AP << /N << /Two 18 0 R >> >> >>',
      18: form('0 0 100 100 re f'),
    },
    'the file remembers which website they come from': { ...base, 1: '<< /Type /Catalog /Pages 2 0 R /Names << /IDS << /Names [(0123456789abcdef) << /Type /SpiderContentSet /S /SIS /O [10 0 R 11 0 R] >>] >> >> >>' },
  };
  for (const [when, objects] of Object.entries(files)) {
    it(`when ${when}`, async () => {
      const input = objectPdf(objects);
      expect(await plainText(input)).toContain('SECRET-PICTURE');
      const output = await redactFirstPage(input);
      const left = await plainText(output);
      expect(left).not.toContain('SECRET-PICTURE');
      expect(left).not.toContain('SECRET-LETTER');
      expect((await renderPage(output, 2)).data).toEqual((await renderPage(input, 2)).data);
    });
  }
});

describe('the other pages keep everything they draw', () => {
  const files: Record<string, Record<number, string>> = {
    'forms that use the fonts of the page around them': { ...base, 4: page(6, '/Resources << /Font << /F1 9 0 R >> /XObject << /Outer 12 0 R >> >>'), 6: stream('/Outer Do'), 12: form('/Inner Do', '/Resources << /XObject << /Inner 13 0 R >> >>'), 13: form('BT /F1 14 Tf 20 160 Td (Public page) Tj ET') },
    'drawn letters that use the pictures of the page': {
      ...base,
      4: page(6, '/Resources << /Font << /F2 16 0 R >> /XObject << /Dots 12 0 R >> >>'),
      6: stream('BT /F2 40 Tf 20 50 Td (aa) Tj ET'),
      12: picture('0Zz0Zz0Zz'),
      16: '<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1 1] /FontMatrix [1 0 0 1 0 0] /CharProcs << /box 17 0 R >> /Encoding << /Differences [97 /box] >> /FirstChar 97 /LastChar 97 /Widths [1] >>',
      17: stream('1 0 d0 q 0.8 0 0 0.8 0 0 cm /Dots Do Q'),
    },
    'soft masks and shadings': {
      ...base,
      4: page(6, '/Resources << /ExtGState << /G1 << /SMask << /Type /Mask /S /Luminosity /G 12 0 R >> >> >> /Shading << /S1 13 0 R >> >>'),
      6: stream('/G1 gs 0 0 300 200 re f'),
      12: form('/S1 sh', '/Group << /S /Transparency /CS /DeviceGray >>'),
      13: '<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 300 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> /Extend [true true] >>',
    },
    'names that are written with codes': { ...base, 4: page(6, '/Resources << /Font << /F#20#41 9 0 R >> /XObject << /B#c3#bc 12 0 R >> >>'), 6: stream('BT /F#20A 14 Tf 20 160 Td (Public page) Tj ET q 90 0 0 90 0 0 cm /B\xc3\xbc Do Q'), 12: picture('0Zz0Zz0Zz') },
    'instructions that only viewers can read': { ...base, 4: page(6, '/Resources << /Font << /F1 9 0 R >> /XObject << /Dots 12 0 R >> >>'), 6: brotli('BT /F1 14 Tf 20 160 Td (Public page) Tj ET q 90 0 0 90 0 0 cm /Dots Do Q'), 12: picture('0Zz0Zz0Zz') },
    'forms that only viewers can read': { ...base, 4: page(6, '/Resources << /XObject << /Outer 12 0 R /Dots 13 0 R >> >>'), 6: stream('/Outer Do'), 12: brotli('q 90 0 0 90 0 0 cm /Dots Do Q', FORM), 13: picture('0Zz0Zz0Zz') },
    'forms that only viewers can read, and that are on the redacted page as well': {
      ...base,
      4: page(6, '/Resources << /XObject << /Logo 12 0 R >> >>'),
      5: brotli('q 200 0 0 100 50 50 cm /Photo Do Q /Letter Do /Logo Do'),
      6: brotli('/Logo Do'),
      7: '<< /Font << /F1 9 0 R >> /XObject << /Photo 10 0 R /Letter 11 0 R /Logo 12 0 R >> >>',
      12: brotli('q 90 0 0 90 0 0 cm /Dots Do Q', `${FORM} /Resources << /XObject << /Dots 13 0 R >> >>`),
      13: picture('0Zz0Zz0Zz'),
    },
  };
  for (const [what, objects] of Object.entries(files)) {
    it(what, async () => {
      const input = objectPdf(objects);
      const before = await renderPage(input, 2);
      expect(new Set(before.data).size).toBeGreaterThan(1); // something is drawn
      const output = await redactFirstPage(input);
      expect((await renderPage(output, 2)).data).toEqual(before.data);
      expect(await plainText(output)).not.toContain('SECRET');
    });
  }
});

describe('pages that cannot be read must be redacted as well if it is unclear what belongs to them', () => {
  const files: Record<string, Record<number, string>> = {
    'the page has the same list as a redacted one': { ...base, 4: page(6, shared), 6: brotli('BT /F1 14 Tf 20 160 Td (Public page) Tj ET') },
    'the page is damaged and has the same list as a redacted one': { ...base, 4: page(6, shared), 6: stream('/Letter Do', '/Unfinished <<') },
    'a form on it has the same list as a redacted page': { ...base, 4: page(6, '/Resources << /XObject << /Header 12 0 R >> >>'), 6: stream('/Header Do'), 12: brotli('BT /F1 14 Tf 20 160 Td (Public page) Tj ET', `${FORM} ${shared}`) },
    'forms on both pages have the same list': {
      ...base,
      3: page(5, '/Resources << /XObject << /Body 12 0 R >> >>'),
      4: page(6, '/Resources << /XObject << /Body 13 0 R >> >>'),
      5: stream('/Body Do'),
      6: stream('/Body Do'),
      12: form('/Letter Do', shared),
      13: brotli('BT /F1 14 Tf 20 160 Td (Public page) Tj ET', `${FORM} ${shared}`),
    },
  };
  for (const [when, objects] of Object.entries(files)) {
    it(when, async () => {
      const input = objectPdf(objects);
      await expect(redactFirstPage(input)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Page 2 may contain pictures of a redacted page, but it can’t be read completely. Mark an area on this page as well, so that nothing is left behind.',
      });
      const both = await redactPdf(source(input), [0, 1].map((pageIndex) => ({ ...blackFirstPage()[0]!, pageIndex })), { removeHiddenInformation: false });
      expect(await plainText(both)).not.toContain('SECRET');
    });
  }
});
