// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNull, PDFString } from '@cantoo/pdf-lib';
import { usePageWorkspace } from '../../src/features/shared/usePageWorkspace';
import type { FileEntry } from '../../src/hooks/useFileList';
import { assembleInPlace } from '../../src/pdf/engines/assemble';
import { makeTextPdf, source } from '../helpers/fixtures';

afterEach(cleanup);

/** A file with one bookmark and one text field. */
async function reportWithBookmarkAndForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeTextPdf({ pages: 2, label: 'Report' }));
  const ctx = doc.context;
  const root = ctx.nextRef();
  const item = ctx.register(ctx.obj({ Title: PDFString.of('Chapter 1'), Parent: root, Dest: [doc.getPage(0).ref, 'XYZ', PDFNull, PDFNull, PDFNull] }));
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: item, Last: item, Count: 1 }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  doc.getForm().createTextField('name').addToPage(doc.getPage(1), { x: 50, y: 200, width: 200, height: 20 });
  return doc.save();
}

describe('Organize', () => {
  it('keeps the first file’s bookmarks and form when a page of another file is moved to the front', async () => {
    const data: Record<string, Uint8Array> = { a: await reportWithBookmarkAndForm(), b: await makeTextPdf({ pages: 1, label: 'Cover' }) };
    const entry = (id: string, pageCount: number) => ({ id, name: `${id}.pdf`, size: 1, kind: 'pdf', status: 'ready', pageCount }) as unknown as FileEntry;
    const entries = [entry('a', 2), entry('b', 1)];
    const { result } = renderHook(() => usePageWorkspace(entries));
    act(() => result.current.reorder(['b:0', 'a:0', 'a:1']));
    const { files, plan } = result.current.plan();
    const out = await PDFDocument.load(await assembleInPlace(files.map((f) => source(data[f.id]!, f.name)), plan));
    expect(out.getPageCount()).toBe(3);
    expect(out.catalog.has(PDFName.of('Outlines'))).toBe(true);
    expect(out.getForm().getFields().map((f) => f.getName())).toEqual(['name']);
  });
});
