import { expect, it } from 'vitest';
import { PDFDocument, PDFName, type PDFRef } from '@cantoo/pdf-lib';
import { assembleInPlace } from '../helpers/assemble';
import { source } from '../helpers/fixtures';
import { pageInfo } from '../helpers/pdfjs';

/** A tagged document has one object per structure element: long reports reach 100,000 and more. */
async function tagged(elements: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const ctx = doc.context;
  const root = ctx.nextRef();
  const kids: PDFRef[] = Array.from({ length: elements }, () => ctx.register(ctx.obj({ Type: 'StructElem', S: 'Span', P: root, Pg: page.ref, K: 0 })));
  ctx.assign(root, ctx.obj({ Type: 'StructTreeRoot', K: kids }));
  doc.catalog.set(PDFName.of('StructTreeRoot'), root);
  return doc.save({ useObjectStreams: false });
}

it('saves files with many objects in a time that grows with their number, not with its square', async () => {
  const [few, many] = [await tagged(15_000), await tagged(60_000)];
  const timed = async (input: Uint8Array): Promise<number> => {
    const started = performance.now();
    const out = await assembleInPlace([source(input)], [{ source: 0, page: 0, rotate: 90 }]);
    const time = performance.now() - started;
    expect((await pageInfo(out))[0]!.rotation).toBe(90);
    return time;
  };
  // Side by side, so that a busy computer slows both. The best of several is the least disturbed.
  const times: [number, number][] = [];
  for (let i = 0; i < 3; i++) times.push([await timed(few), await timed(many)]);
  const [short, long] = [0, 1].map((k) => Math.min(...times.map((pair) => pair[k]!))) as [number, number];
  // Four times as many: about 4 when all is well, 16 when each object looks at all the others.
  expect(long / short).toBeLessThan(9);
}, 120_000);
