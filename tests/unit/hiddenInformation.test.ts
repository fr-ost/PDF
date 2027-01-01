import { describe, expect, it } from 'vitest';
import { redactPdf } from '../../src/pdf/engines/redact';
import { makeJpeg, source } from '../helpers/fixtures';
import { objectPdf, plainText, stream } from '../helpers/objectPdf';
import { extractText, openWithPdfjs, renderPage } from '../helpers/pdfjs';

const page = (contents: number, extra = '') => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${contents} 0 R /Resources << /Font << /F1 9 0 R >> >> ${extra} >>`;
const file = (dict = '') => `<< /Type /Filespec /F (report.xml) /UF (report.xml) /EF << /F 20 0 R >> ${dict} >>`;
const catalog = (extra: string) => ({ 1: `<< /Type /Catalog /Pages 2 0 R ${extra} >>` });
const secondPage = (extra: string) => ({ 4: page(6, extra) });

/** Two pages; the first is redacted. The secret is stored somewhere else in the file. */
const pdf = (extra: Record<number, string>) => objectPdf({
  1: '<< /Type /Catalog /Pages 2 0 R >>',
  2: '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
  3: page(5),
  4: page(6),
  5: stream('BT /F1 14 Tf 20 160 Td (One) Tj ET'),
  6: stream('BT /F1 14 Tf 20 160 Td (Two) Tj ET'),
  9: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  20: stream('<Name>SECRET</Name>', '/Type /EmbeddedFile'),
  ...extra,
});
const redactFirstPage = (input: Uint8Array) =>
  redactPdf(source(input), [{ pageIndex: 0, image: { kind: 'jpeg', bytes: makeJpeg(60, 40, 80, (ctx) => ctx.fillRect(0, 0, 60, 40)) }, width: 300, height: 200, textItems: [] }], { removeHiddenInformation: true });

const field = (extra: string) => `<< /FT /Tx /T (field) ${extra} >>`;
const widget = (extra: string) => `<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Alice) /Rect [20 100 120 120] /P 4 0 R /AP << /N 14 0 R >> ${extra} >>`;
const appearance = { 14: stream('/Tx BMC BT /F1 12 Tf 2 5 Td (Alice) Tj ET EMC', '/Type /XObject /Subtype /Form /BBox [0 0 100 20] /Resources << /Font << /F1 9 0 R >> >>') };
const script = '<< /S /JavaScript /JS (app.alert\\("SECRET"\\)) >>';

describe('“Remove hidden information” leaves nothing behind in', () => {
  const files: Record<string, Record<number, string>> = {
    'attachments': { ...catalog('/Names << /EmbeddedFiles << /Names [(report.xml) 21 0 R] >> >>'), 21: file() },
    'files that belong to the document (electronic invoices)': { ...catalog('/AF [21 0 R]'), 21: file('/AFRelationship /Data') },
    'files that belong to a page, a picture or a comment': {
      ...secondPage('/AF 22 0 R /Annots [23 0 R]'),
      21: file(),
      22: '[21 0 R]',
      23: '<< /Type /Annot /Subtype /Square /Rect [10 10 50 50] /AF [21 0 R] >>',
    },
    'files that are pinned to a page': {
      ...secondPage('/Annots [22 0 R 23 0 R 24 0 R]'),
      21: file(),
      22: '<< /Type /Annot /Subtype /FileAttachment /Rect [10 10 30 30] /FS 21 0 R /Contents (SECRET) /Popup 23 0 R >>',
      23: '<< /Type /Annot /Subtype /Popup /Rect [50 10 90 30] /Parent 22 0 R /Contents (SECRET) >>',
      24: '<< /Type /Annot /Subtype /Text /Rect [10 50 30 70] /Contents (A reply) /IRT 22 0 R >>',
    },
    'page templates and stored drawings': {
      ...catalog('/Names << /Templates << /Names [(SECRET) 21 0 R] >> /AP << /Names [(SECRET) 22 0 R] >> >>'),
      21: `<< /Type /Template /MediaBox [0 0 300 200] /Contents 23 0 R /Resources << /Font << /F1 9 0 R >> >> >>`,
      22: stream('BT /F1 14 Tf (SECRET) Tj ET', '/Type /XObject /Subtype /Form /BBox [0 0 300 200] /Resources << /Font << /F1 9 0 R >> >>'),
      23: stream('BT /F1 14 Tf 20 160 Td (SECRET) Tj ET'),
    },
    'the certificates of an old signature': { ...catalog('/DSS << /Certs [21 0 R] >>'), 21: stream('CN=SECRET') },
    'the certificate of a signature that is not valid any more': {
      ...catalog('/AcroForm << /Fields [21 0 R] /SigFlags 3 >>'),
      ...secondPage('/Annots [21 0 R]'),
      ...appearance,
      21: '<< /Type /Annot /Subtype /Widget /FT /Sig /T (signature) /V 22 0 R /Rect [20 100 120 120] /P 4 0 R /AP << /N 14 0 R >> >>',
      22: '<< /Type /Sig /Filter /Adobe.PPKLite /ByteRange [0 0 0 0] /Contents (CN=SECRET) /Reason (SECRET) >>',
    },
    'scripts of the document': { ...catalog(`/OpenAction ${script} /AA << /WC ${script} >> /Names << /JavaScript << /Names [(SECRET) ${script}] >> >>`) },
    'scripts of a page, a button, a link and a video': {
      ...secondPage(`/AA << /O ${script} >> /Annots [21 0 R 22 0 R 23 0 R]`),
      21: `<< /Type /Annot /Subtype /Widget /FT /Btn /T (button) /Rect [20 10 80 30] /A ${script} /AA << /E ${script} /X << /S /Named /N /NextPage >> >> >>`,
      22: `<< /Type /Annot /Subtype /Link /Rect [20 40 80 60] /A << /S /GoTo /D [3 0 R /Fit] /Next [<< /S /Named /N /Print >> ${script}] >> >>`,
      23: '<< /Type /Annot /Subtype /Screen /Rect [20 70 80 90] /A << /S /Rendition /OP 0 /JS (play\\("SECRET"\\)) >> >>',
    },
    'scripts of form fields': {
      ...catalog('/AcroForm << /Fields [21 0 R 22 0 R] /CO [21 0 R] >>'),
      ...secondPage('/Annots [23 0 R 22 0 R]'),
      ...appearance,
      21: field(`/AA << /C 24 0 R /F ${script} >> /Kids [23 0 R]`),
      22: widget(`/AA << /K ${script} >>`),
      23: '<< /Type /Annot /Subtype /Widget /Parent 21 0 R /Rect [20 60 120 80] /P 4 0 R /AP << /N 14 0 R >> >>',
      24: `<< /S /JavaScript /JS 25 0 R >>`,
      25: stream('var name = "SECRET";'),
    },
    'form fields that are on no page': {
      ...catalog('/AcroForm << /Fields [21 0 R 22 0 R 24 0 R] /CO [21 0 R] >>'),
      ...secondPage('/Annots [24 0 R]'),
      ...appearance,
      21: field('/V (SECRET) /DV (SECRET)'),
      22: '<< /T (group) /Kids [23 0 R] >>',
      23: '<< /FT /Tx /T (inner) /Parent 22 0 R /V (SECRET) >>',
      24: widget(''),
    },
    'the title of an article that runs through the pages': {
      ...catalog('/Threads [21 0 R]'),
      ...secondPage('/B [22 0 R]'),
      21: '<< /Type /Thread /F 22 0 R /I << /Title (SECRET) >> >>',
      22: '<< /Type /Bead /T 21 0 R /N 22 0 R /V 22 0 R /P 4 0 R /R [10 10 290 190] >>',
    },
    'the records of a mail merge': {
      ...catalog('/DPartRoot << /Type /DPartRoot /DPartRootNode 21 0 R >>'),
      ...secondPage('/DPart 21 0 R'),
      21: '<< /Type /DPart /Start 3 0 R /End 4 0 R /DPM << /Recipient (SECRET) >> >>',
    },
    'the working copy of a drawing program': {
      ...secondPage('/Annots [21 0 R]'),
      21: '<< /Type /Annot /Subtype /Stamp /Rect [20 100 120 120] /AP << /N 22 0 R >> >>',
      22: stream('0 0 100 20 re f', '/Type /XObject /Subtype /Form /BBox [0 0 100 20] /PieceInfo << /Illustrator << /Private << /Text (SECRET) >> >> >>'),
    },
  };
  for (const [where, objects] of Object.entries(files)) {
    it(where, async () => {
      const input = pdf(objects);
      expect(await plainText(input)).toContain('SECRET');
      const output = await redactFirstPage(input);
      expect(await plainText(output)).not.toContain('SECRET');
      expect(await extractText(output)).toEqual(['', 'Two']);
    });
  }
});

describe('“Remove hidden information” keeps', () => {
  it('links, page numbers, layers and the visible answers of a form', async () => {
    const input = pdf({
      ...catalog('/AcroForm << /Fields [22 0 R] >> /Names << /Dests << /Names [(chapter.2) [4 0 R /Fit]] >> /JavaScript << /Names [] >> >> /PageLabels << /Nums [0 << /P (A-) /S /D >>] >> /OCProperties << /OCGs [23 0 R] /D << /Order [23 0 R] >> >>'),
      ...secondPage('/Annots [21 0 R 22 0 R 24 0 R]'),
      ...appearance,
      21: `<< /Type /Annot /Subtype /Link /Rect [20 40 80 60] /Dest (chapter.2) >>`,
      22: widget(''),
      23: '<< /Type /OCG /Name (Drawing) >>',
      24: `<< /Type /Annot /Subtype /Link /Rect [20 10 80 30] /A << /S /GoTo /D [3 0 R /Fit] /Next ${script} >> >>`,
    });
    const doc = await openWithPdfjs(await redactFirstPage(input));
    const annotations = await (await doc.getPage(2)).getAnnotations();
    expect(annotations.map((a) => a.dest ?? a.fieldValue)).toEqual(['chapter.2', [expect.anything(), { name: 'Fit' }], 'Alice']);
    expect(await doc.getDestination('chapter.2')).not.toBeNull();
    expect(await doc.getPageLabels()).toEqual(['A-1', 'A-2']);
    expect((await doc.getOptionalContentConfig()).getOrder()).toHaveLength(1);
    await doc.loadingTask.destroy();
  });

  it('a font that happens to be called like the entry for attached files', async () => {
    const input = pdf({ 4: page(6).replace('/F1 9', '/AF 9'), 6: stream('BT /AF 14 Tf 20 160 Td (Two) Tj ET') });
    expect((await renderPage(await redactFirstPage(input), 2)).data).toEqual((await renderPage(input, 2)).data);
  });
});
