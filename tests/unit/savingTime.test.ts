import { expect, it } from 'vitest';
import { PDFDocument, PDFName, type PDFRef } from '@cantoo/pdf-lib';
import { assembleInPlace } from '../../src/pdf/engines/assemble';
import { source } from '../helpers/fixtures';
import { pageInfo } from '../helpers/pdfjs';

it('saves files with many objects in seconds (the time must not grow with the square of their number)', async () => {
  // A tagged document has one object per structure element: long reports reach 100,000 and more.
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const ctx = doc.context;
  const root = ctx.nextRef();
  const kids: PDFRef[] = Array.from({ length: 60_000 }, () => ctx.register(ctx.obj({ Type: 'StructElem', S: 'Span', P: root, Pg: page.ref, K: 0 })));
  ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: kids }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), root);
  const input = await doc.save({ useObjectStreams: false });

  const started = performance.now();
  const out = await assembleInPlace([source(input)], [{ source: 0, page: 0, rotate: 90 }]);
  const seconds = (performance.now() - started) / 1000;
  expect((await pageInfo(out))[0]!.rotation).toBe(90);
  expect(seconds).toBeLessThan(6);
});
