/** Pictures that are already in a PDF: moved, resized, replaced and deleted where the page draws them. */
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import type { Matrix } from '@/pdf/engines/geometry';
import { savePdf } from '@/pdf/engines/load';
import type { PageContent } from '@/pdf/text/content';
import { describeImages, imageId } from '@/pdf/text/describe';
import type { ImageChange } from '@/pdf/text/model';
import { rawText } from '@/pdf/text/pdfObjects';
import { changeImages, openPage, pageWith } from '../helpers/editing';
import { latin1, rawPdf } from '../helpers/rawPdf';

const picture = (c: PDFContext, name = 'photo', extra: Record<string, string | number | boolean> = {}): PDFRef =>
  c.register(c.stream(new Uint8Array(6), { Type: 'XObject', Subtype: 'Image', Width: 2, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Marker: name, ...extra }));
const photos = (c: PDFContext): Record<string, unknown> => ({ XObject: { Im1: picture(c) } });
const places = (content: PageContent): number[][] => content.images.map((image) => image.matrix.map((v) => Math.round(v * 100) / 100));
const markers = (content: PageContent): string[] => content.images.map((image) => String(image.stream?.dict.get(PDFName.of('Marker'))));
const seen = (content: PageContent): number[][] => describeImages(content).map((image) => image.box.map((v) => Math.round(v * 100) / 100));

describe('pictures', () => {
  it('are listed with the part of them that can be seen', async () => {
    const { content } = await openPage(await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q q 0 0 40 40 re W n 100 0 0 100 0 0 cm /Im1 Do Q', { resources: photos }));
    expect(describeImages(content)).toEqual([
      { id: imageId(content.images[0]!), matrix: [200, 0, 0, 100, 50, 60], box: [50, 60, 250, 160], width: 2, height: 1, opacity: 1 },
      { id: imageId(content.images[1]!), matrix: [100, 0, 0, 100, 0, 0], box: [0, 0, 40, 40], width: 2, height: 1, opacity: 1 },
    ]);
  });

  it('move and grow without touching anything else', async () => {
    const doc = await pageWith('0.5 0 0 0.5 10 0 cm q 200 0 0 100 50 60 cm /Im1 Do Q q 20 0 0 20 5 5 cm /Im1 Do Q BT /F1 10 Tf 50 700 Td (Text) Tj ET', { resources: photos });
    const before = await openPage(doc);
    const moved: Matrix = [300, 0, 0, 150, 100, 400];
    const after = await changeImages(doc, ([first]) => [{ id: first!, matrix: moved }]);
    expect(places(after.content)).toEqual([moved, places(before.content)[1]]);
    expect(after.content.shows[0]!.tm).toEqual(before.content.shows[0]!.tm);
    expect(after.content.shows[0]!.state.ctm).toEqual(before.content.shows[0]!.state.ctm);
  });

  it('disappear one at a time, even when it is the same picture', async () => {
    const doc = await pageWith('q 10 0 0 10 0 0 cm /Im1 Do Q q 20 0 0 20 50 50 cm /Im1 Do Q q 30 0 0 30 90 90 cm BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q', { resources: photos });
    const after = await changeImages(doc, ([first, , inline]) => [{ id: first!, deleted: true }, { id: inline!, deleted: true }]);
    expect(places(after.content)).toEqual([[20, 0, 0, 20, 50, 50]]);
  });

  it('take their crop along', async () => {
    const doc = await pageWith('q 50 50 100 100 re W n q 200 0 0 200 0 0 cm /Im1 Do Q Q', { resources: photos });
    const after = await changeImages(doc, ([first]) => [{ id: first!, matrix: [400, 0, 0, 400, 100, 0] }]);
    expect(places(after.content)).toEqual([[400, 0, 0, 400, 100, 0]]);
    expect(seen(after.content)).toEqual([[200, 100, 400, 300]]);
  });

  it('leave the crop of the page when they move out of it', async () => {
    const doc = await pageWith('0 0 200 200 re W n 0.5 g q 100 0 0 100 10 10 cm /Im1 Do Q', { resources: photos });
    const after = await changeImages(doc, ([first]) => [{ id: first!, matrix: [100, 0, 0, 100, 300, 300] }]);
    expect(seen(after.content)).toEqual([[300, 300, 400, 400]]);
  });

  it('stay as transparent and as coloured as they were', async () => {
    const resources = (c: PDFContext): Record<string, unknown> => ({
      XObject: { Im1: picture(c), M: picture(c, 'stencil', { ImageMask: true }) }, ExtGState: { Half: c.register(c.obj({ Type: 'ExtGState', ca: 0.5, BM: 'Multiply' })) },
    });
    const doc = await pageWith('q 0 0 100 100 re W n /Half gs 1 0 0 rg 90 0 0 90 0 0 cm /Im1 Do /M Do Q', { resources });
    const after = await changeImages(doc, (ids) => ids.map((id) => ({ id, matrix: [90, 0, 0, 90, 200, 200] })));
    expect(after.content.images.map(({ state }) => [state.fillAlpha, String(state.blend)])).toEqual([[0.5, '/Multiply'], [0.5, '/Multiply']]);
    expect(after.content.images[1]!.state.fill.css).toBe('#ff0000');
  });

  it('change on one page only when pages share a drawing', async () => {
    const doc = await rawPdf((c) => {
      const form = c.register(c.stream(latin1('q 50 0 0 50 0 0 cm /Im1 Do Q'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 60, 60], Resources: { XObject: { Im1: picture(c) } } }));
      return [1, 2].map(() => ({ content: 'q 1 0 0 1 100 100 cm /Fm Do Q', resources: { XObject: { Fm: form } } }));
    });
    const after = await changeImages(doc, ([first]) => [{ id: first!, matrix: [50, 0, 0, 50, 300, 300] }]);
    expect(seen(after.content)).toEqual([[300, 300, 350, 350]]);
    expect(places((await openPage(after.doc, 1)).content)).toEqual([[50, 0, 0, 50, 100, 100]]);
  });

  it('can be replaced', async () => {
    const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q q 20 0 0 20 5 5 cm /Im1 Do Q', { resources: photos });
    const other = (copy: PDFDocument): Map<string, PDFRef> => new Map([['new', picture(copy.context, 'other')]]);
    const fit: Matrix = [0.5, 0, 0, 1, 0.25, 0];
    const after = await changeImages(doc, ([first]) => [{ id: first!, replacement: { picture: 'new', fit } }], other);
    expect(markers(after.content)).toEqual(['/other', '/photo']);
    expect(places(after.content)[0]).toEqual([100, 0, 0, 100, 100, 60]);
    const moved = await changeImages(doc, ([first]) => [{ id: first!, replacement: { picture: 'new', fit }, matrix: [400, 0, 0, 200, 0, 0] }], other);
    expect(places(moved.content)[0]).toEqual([200, 0, 0, 200, 100, 0]);
  });

  it('keep a round crop', async () => {
    const doc = await pageWith('q 50 0 m 100 50 l 50 100 l 0 50 l h W* n q 100 0 0 100 0 0 cm /Im1 Do Q Q', { resources: photos });
    const { content } = await changeImages(doc, ([first]) => [{ id: first!, matrix: [100, 0, 0, 100, 200, 300] }]);
    const { clip } = content.images[0]!.state;
    expect([clip!.isBox, clip!.own, clip!.outer]).toEqual([false, [200, 300, 300, 400], undefined]);
    expect(clip!.ops()).toMatch(/ l h W\* n$/);
  });

  it('take their soft mask along', async () => {
    const resources = (c: PDFContext): Record<string, unknown> => {
      const group = c.register(c.stream(latin1('1 g 0 0 100 100 re f'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Group: { S: 'Transparency', CS: 'DeviceGray' } }));
      return { ...photos(c), ExtGState: { Soft: c.obj({ SMask: { Type: 'Mask', S: 'Luminosity', G: group } }) } };
    };
    const doc = await pageWith('/Soft gs q 100 0 0 100 0 0 cm /Im1 Do Q', { resources });
    const { content } = await changeImages(doc, ([first]) => [{ id: first!, matrix: [200, 0, 0, 200, 300, 400] }]);
    expect(places(content)).toEqual([[200, 0, 0, 200, 300, 400]]);
    expect(content.images[0]!.state.mask!.ctm).toEqual([2, 0, 0, 2, 300, 400]);
  });

  it('stay in their order, whichever was changed first', async () => {
    const doc = await pageWith('q 0 0 50 50 re W n q 90 0 0 90 0 0 cm /Im1 Do Q q 80 0 0 80 0 0 cm /Im1 Do Q Q', { resources: photos });
    const { content } = await changeImages(doc, ([first, second]) => [{ id: second!, matrix: [80, 0, 0, 80, 200, 200] }, { id: first!, matrix: [90, 0, 0, 90, 200, 200] }]);
    expect(places(content).map(([width]) => width)).toEqual([90, 80]);
  });

  it('keep every byte of their data', async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    const doc = await rawPdf(() => [{ content: Uint8Array.from([...latin1('q 100 0 0 100 0 0 cm BI /W 16 /H 16 /BPC 8 /CS /G ID '), ...bytes, ...latin1(' EI Q')]) }]);
    const { content } = await changeImages(doc, ([first]) => [{ id: first!, matrix: [100, 0, 0, 100, 200, 200] }]);
    const { op, unit } = content.images[0]!;
    expect(rawText(unit.bytes.subarray(op.start, op.end))).toContain(rawText(bytes));
  });

  it('are not masked or faded twice in a group', async () => {
    const resources = (c: PDFContext): Record<string, unknown> => {
      const mask = c.register(c.stream(latin1('1 g 0 0 100 100 re f'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Group: { S: 'Transparency', CS: 'DeviceGray' } }));
      const group = c.stream(latin1('q 100 0 0 100 0 0 cm /Im1 Do Q'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 100, 100], Group: { S: 'Transparency' }, Resources: photos(c) } as never);
      return { XObject: { Fm: c.register(group) }, ExtGState: { Soft: c.obj({ ca: 0.5, SMask: { Type: 'Mask', S: 'Luminosity', G: mask } }) } };
    };
    const doc = await pageWith('q /Soft gs /Fm Do Q', { resources });
    const written = async (matrix: Matrix): Promise<PageContent> => (await changeImages(doc, ([first]) => [{ id: first!, matrix }])).content;
    const inside = await written([50, 0, 0, 50, 0, 0]);
    expect(rawText(inside.units[1]!.bytes)).not.toContain(' gs');
    expect(inside.images[0]!.state.fillAlpha).toBe(0.5);
    // Out of the group, the picture needs what the group had.
    const outside = (await written([100, 0, 0, 100, 300, 300])).images[0]!;
    expect([outside.unit.id, outside.state.fillAlpha, outside.state.mask?.ctm]).toEqual(['', 0.5, [1, 0, 0, 1, 300, 300]]);
  });

  it('can be made transparent', async () => {
    const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q BT /F1 10 Tf 50 700 Td (Text) Tj ET', { resources: photos });
    const { content } = await changeImages(doc, ([first]) => [{ id: first!, opacity: 0.4 }]);
    expect([content.images[0]!.state.fillAlpha, content.shows[0]!.state.fillAlpha]).toEqual([0.4, 1]);
  });

  describe('that are deleted', () => {
    const kept = async (doc: PDFDocument, changes: (ids: string[]) => ImageChange[]): Promise<string[]> => {
      const saved = await PDFDocument.load(await savePdf((await changeImages(doc, changes)).doc));
      return saved.context.enumerateIndirectObjects().flatMap(([, o]) => (o instanceof PDFRawStream ? (o.dict.get(PDFName.of('Marker'))?.toString() ?? []) : [])).sort();
    };

    it('do not stay in the file', async () => {
      const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q q 9 0 0 9 0 0 cm /Im2 Do Q', { resources: (c) => ({ XObject: { Im1: picture(c), Im2: picture(c, 'logo') } }) });
      expect(await kept(doc, ([first]) => [{ id: first!, deleted: true }])).toEqual(['/logo']);
      expect(await kept(doc, ([first]) => [{ id: first!, matrix: [1, 0, 0, 1, 0, 0] }])).toEqual(['/logo', '/photo']);
    });

    it('stay when the page draws them again', async () => {
      const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q q 9 0 0 9 0 0 cm /Im1 Do Q', { resources: photos });
      expect(await kept(doc, ([first]) => [{ id: first!, deleted: true }])).toEqual(['/photo']);
      expect(await kept(doc, (ids) => ids.map((id) => ({ id, deleted: true })))).toEqual([]);
    });

    it('stay when a form that is switched off needs them', async () => {
      const doc = await pageWith('q 200 0 0 100 50 60 cm /Im1 Do Q /Fm Do', {
        resources: (c) => {
          const layer = c.register(c.obj({ Type: 'OCG', Name: PDFString.of('Layer') }));
          c.lookup(c.trailerInfo.Root, PDFDict).set(PDFName.of('OCProperties'), c.obj({ OCGs: [layer], D: { OFF: [layer] } }));
          return { XObject: { Im1: picture(c), Fm: c.register(c.stream(latin1('/Im1 Do'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 9, 9], OC: layer })) } };
        },
      });
      expect(await kept(doc, ([first]) => [{ id: first!, deleted: true }])).toEqual(['/photo']);
    });
  });
});
