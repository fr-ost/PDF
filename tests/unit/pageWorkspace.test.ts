// @vitest-environment jsdom
/** The list of pages behind Organize, Reorder and Rotate. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { usePageWorkspace } from '@/features/shared/usePageWorkspace';
import type { FileEntry } from '@/hooks/useFileList';

afterEach(cleanup);

const file = (id: string, pageCount: number): FileEntry => ({ id, name: `${id}.pdf`, size: 1, kind: 'pdf', status: 'ready', pageCount }) as unknown as FileEntry;

/** Pages as "file, page number, rotation", blank ones with a "-". */
function start(...files: FileEntry[]) {
  const { result, rerender } = renderHook(({ entries }) => usePageWorkspace(entries), { initialProps: { entries: files } });
  const ws = () => result.current;
  return {
    ws,
    shown: () => ws().plan().plan.map(({ source, page, rotate, isBlank }) => `${ws().plan().files[source]!.id}${isBlank ? '-' : ''}${page + 1}${rotate ? `/${rotate}` : ''}`).join(' '),
    selected: () => ws().pages.flatMap(({ key }, i) => (ws().selected.has(key) ? [i + 1] : [])),
    /** Selects pages by where they are now, from 1. */
    select: (...places: number[]) => act(() => ws().setSelected(new Set(places.map((place) => ws().pages[place - 1]!.key)))),
    keys: (...places: number[]) => places.map((place) => ws().pages[place - 1]!.key),
    run: (change: (ws: ReturnType<typeof usePageWorkspace>) => unknown) => act(() => void change(ws())),
    setFiles: (...entries: FileEntry[]) => rerender({ entries }),
  };
}

describe('copies of pages', () => {
  it('come after the last of the copied pages, look like them and are selected', () => {
    const { shown, selected, select, run } = start(file('a', 4));
    select(1, 3);
    run((ws) => ws.rotate(ws.selected, 90));
    run((ws) => ws.duplicate(ws.selected));
    expect(shown()).toBe('a1/90 a2 a3/90 a1/90 a3/90 a4');
    expect(selected()).toEqual([4, 5]);
    // And once more.
    run((ws) => ws.duplicate(ws.selected));
    expect(shown()).toBe('a1/90 a2 a3/90 a1/90 a3/90 a1/90 a3/90 a4');
  });

  it('are pages of their own', () => {
    const { shown, keys, run } = start(file('a', 2));
    run((ws) => ws.duplicate(keys(1)));
    run((ws) => ws.rotate(keys(2), 180));
    run((ws) => ws.remove(keys(1)));
    expect(shown()).toBe('a1/180 a2');
  });
});

describe('blank pages', () => {
  it('come after the selected pages, as large as the last of them', () => {
    const { shown, selected, select, run } = start(file('a', 3));
    select(1, 2);
    run((ws) => ws.rotate(ws.selected, 90));
    run((ws) => ws.addBlank());
    expect(shown()).toBe('a1/90 a2/90 a-2/90 a3');
    expect(selected()).toEqual([3]);
    run((ws) => ws.addBlank());
    expect(shown()).toBe('a1/90 a2/90 a-2/90 a-2/90 a3');
  });

  it('come at the end when nothing is selected', () => {
    const { shown, run } = start(file('a', 1), file('b', 1));
    run((ws) => ws.addBlank());
    expect(shown()).toBe('a1 b1 b-1');
  });

  it('need a page to be like', () => {
    const { ws, shown, keys, run } = start(file('a', 1));
    run((ws) => ws.remove(keys(1)));
    run((ws) => ws.addBlank());
    expect(shown()).toBe('');
    expect(ws().pages).toEqual([]);
  });
});

describe('undo', () => {
  it('takes back every change, one by one, and redo makes them again', () => {
    const { ws, shown, selected, select, keys, run } = start(file('a', 3));
    expect([ws().canUndo, ws().canRedo]).toEqual([false, false]);
    select(2);
    run((ws) => ws.rotate(ws.selected, 90));
    run((ws) => ws.duplicate(ws.selected));
    run((ws) => ws.addBlank());
    run((ws) => ws.reorder([...keys(5), ...keys(1, 2, 3, 4)]));
    run((ws) => ws.remove(keys(1, 2)));
    const steps = ['a1 a2 a3', 'a1 a2/90 a3', 'a1 a2/90 a2/90 a3', 'a1 a2/90 a2/90 a-2/90 a3', 'a3 a1 a2/90 a2/90 a-2/90', 'a2/90 a2/90 a-2/90'];
    expect(shown()).toBe(steps[5]);
    for (const step of steps.slice(0, 5).reverse()) {
      run((ws) => ws.undo());
      expect(shown()).toBe(step);
    }
    expect([ws().canUndo, ws().canRedo]).toEqual([false, true]);
    // What was selected then is selected again.
    expect(selected()).toEqual([2]);
    run((ws) => ws.undo());
    for (const step of steps.slice(1)) {
      run((ws) => ws.redo());
      expect(shown()).toBe(step);
    }
    expect([ws().canUndo, ws().canRedo]).toEqual([true, false]);
  });

  it('also takes back a reset', () => {
    const { ws, shown, keys, run } = start(file('a', 3));
    run((ws) => ws.remove(keys(2)));
    run((ws) => ws.reset());
    expect([shown(), ws().modified]).toEqual(['a1 a2 a3', false]);
    run((ws) => ws.undo());
    expect([shown(), ws().modified]).toEqual(['a1 a3', true]);
  });

  it('does not count what changes nothing, and forgets what was undone after a new change', () => {
    const { ws, keys, run } = start(file('a', 3));
    run((ws) => ws.reorder(keys(1, 2, 3)));
    run((ws) => ws.remove([]));
    run((ws) => ws.reset());
    expect(ws().canUndo).toBe(false);
    run((ws) => ws.remove(keys(1)));
    run((ws) => ws.undo());
    run((ws) => ws.remove(keys(2)));
    expect(ws().canRedo).toBe(false);
  });

  it('knows about files that came and went since', () => {
    const [a, b, c] = [file('a', 2), file('b', 2), file('c', 1)];
    const { ws, shown, keys, run, setFiles } = start(a, b);
    run((ws) => ws.remove(keys(1)));
    run((ws) => ws.duplicate(keys(2)));
    expect(shown()).toBe('a2 b1 b1 b2');
    setFiles(a, b, c);
    expect(shown()).toBe('a2 b1 b1 b2 c1');
    setFiles(a, c);
    expect(shown()).toBe('a2 c1');
    // That a page of the removed file was copied is no change any more.
    run((ws) => ws.undo());
    expect(shown()).toBe('a1 a2 c1');
    expect([ws().canUndo, ws().modified]).toEqual([false, false]);
    run((ws) => ws.redo());
    expect([shown(), ws().canRedo]).toEqual(['a2 c1', false]);
  });

  it('starts again with new files', () => {
    const { ws, shown, keys, run, setFiles } = start(file('a', 2));
    run((ws) => ws.remove(keys(1)));
    setFiles();
    expect([ws().canUndo, ws().pages.length]).toEqual([false, 0]);
    setFiles(file('b', 1));
    setFiles(file('c', 1), file('b', 1));
    expect(shown()).toBe('c1 b1');
  });
});
