// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

vi.mock('../../src/pdf/renderers/documents', () => ({
  loadDocument: async () => ({ numPages: 1, getMetadata: async () => ({ info: {} }), getFieldObjects: async () => null }),
  releaseDocument: () => undefined,
}));

import { useFileList } from '../../src/hooks/useFileList';

afterEach(cleanup);

/** A file whose first bytes arrive after `delay` ms. */
function pdf(name: string, delay = 0): File {
  const file = new File(['%PDF-1.7'], name, { type: 'application/pdf' });
  const bytes = new TextEncoder().encode('%PDF-1.7').buffer;
  file.slice = () => ({ arrayBuffer: () => new Promise((resolve) => setTimeout(() => resolve(bytes), delay)) }) as unknown as Blob;
  return file;
}
const names = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}.pdf`);

describe('adding files', () => {
  it('keeps to the limit when a second batch comes while the first is still checked', async () => {
    const { result } = renderHook(() => useFileList({ accept: ['pdf'], multiple: true, max: 5 }));
    await act(async () => {
      await Promise.all([result.current.add(names(3, 'a').map((n) => pdf(n, 20))), result.current.add(names(4, 'b').map((n) => pdf(n)))]);
    });
    expect(result.current.entries.map((e) => e.name)).toEqual(['a1.pdf', 'a2.pdf', 'a3.pdf', 'b1.pdf', 'b2.pdf']);
    expect(result.current.rejections).toEqual(['b3.pdf', 'b4.pdf'].map((name) => ({ name, reason: 'This tool takes up to 5 files at a time.' })));
  });

  it('takes one file and says why the others were left out', async () => {
    const { result } = renderHook(() => useFileList({ accept: ['pdf'], multiple: false }));
    const text = new File(['hello'], 'notes.txt');
    text.slice = () => ({ arrayBuffer: async () => new TextEncoder().encode('hello').buffer }) as unknown as Blob;
    await act(async () => { await result.current.add([text, pdf('one.pdf'), pdf('two.pdf')]); });
    expect(result.current.entries.map((e) => e.name)).toEqual(['one.pdf']);
    expect(result.current.rejections).toEqual([
      { name: 'notes.txt', reason: 'This doesn’t look like a PDF file.' },
      { name: 'two.pdf', reason: 'This tool takes one file at a time.' },
    ]);
  });
});
