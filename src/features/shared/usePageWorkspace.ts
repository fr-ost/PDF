/**
 * Page-level workspace state shared by Rotate, Reorder, Delete, Extract and
 * Organize: an ordered list of page references (file + page index + extra
 * rotation) plus a selection, and what both were before each change. Nothing
 * here touches PDF bytes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileEntry } from '../../hooks/useFileList';
import type { PagePlanItem } from '../../pdf/engines/assemble';
import { normalizeQuarter } from './rotation';

export interface WorkspacePage {
  key: string;
  fileId: string;
  pageIndex: number;
  /** Clockwise rotation added on top of the page's own rotation. */
  rotation: number;
  /** An empty page as large as this one, instead of the page itself. */
  isBlank?: boolean;
}

interface View {
  pages: WorkspacePage[];
  selected: Set<string>;
}
interface History {
  past: View[];
  now: View;
  /** What was undone, the last one first. */
  future: View[];
}

const NOTHING: History = { past: [], now: { pages: [], selected: new Set() }, future: [] };

function pagesFor(entry: FileEntry): WorkspacePage[] {
  return Array.from({ length: entry.pageCount ?? 0 }, (_, i) => ({ key: `${entry.id}:${i}`, fileId: entry.id, pageIndex: i, rotation: 0 }));
}

const isSame = (a: WorkspacePage[], b: WorkspacePage[]): boolean => a.length === b.length && a.every((page, i) => page.key === b[i]!.key && page.rotation === b[i]!.rotation);

/** Puts pages after the last of `keys`. */
const insert = (pages: WorkspacePage[], keys: Set<string>, added: WorkspacePage[]): WorkspacePage[] => pages.toSpliced(pages.findLastIndex((p) => keys.has(p.key)) + 1, 0, ...added);

export function usePageWorkspace(entries: FileEntry[]) {
  const ready = useMemo(() => entries.filter((e) => e.status === 'ready' && e.kind === 'pdf'), [entries]);
  const readyKey = ready.map((e) => `${e.id}:${e.pageCount}`).join('|');
  const [{ past, now, future }, setHistory] = useState(NOTHING);
  const { pages, selected } = now;
  // Files whose pages were added already: pages that are missing now were deleted by the user.
  const known = useRef<FileEntry[]>([]);
  const nextCopy = useRef(1);

  // Keep pages in sync with the files: add pages of new files, drop pages of removed files.
  useEffect(() => {
    const before = known.current;
    known.current = ready;
    const ids = new Set(ready.map((e) => e.id));
    const added = ready.filter((e) => !before.some(({ id }) => id === e.id)).flatMap(pagesFor);
    const update = (view: View): View => {
      // Until the user edits the page list, it always mirrors the file order
      // (files may finish loading in any order).
      const pages = isSame(view.pages, before.flatMap(pagesFor)) ? ready.flatMap(pagesFor) : [...view.pages.filter((p) => ids.has(p.fileId)), ...added];
      const keys = new Set(pages.map((p) => p.key));
      return { pages, selected: new Set([...view.selected].filter((key) => keys.has(key))) };
    };
    setHistory((history) => {
      // Without files there are no edits to keep: the next files start in their own order.
      if (ids.size === 0) return NOTHING;
      const [past, now, future] = [history.past.map(update), update(history.now), history.future.map(update)];
      // Changes to pages of a removed file are none any more.
      return { past: past.filter((view, i) => !isSame(view.pages, (past[i + 1] ?? now).pages)), now, future: future.filter((view, i) => !isSame(view.pages, (future[i - 1] ?? now).pages)) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKey]);

  const change = useCallback((next: (view: View) => View) => {
    setHistory((history) => {
      const now = next(history.now);
      return isSame(now.pages, history.now.pages) ? history : { past: [...history.past, history.now], now, future: [] };
    });
  }, []);
  const undo = useCallback(() => setHistory((history) => (history.past.length ? { past: history.past.slice(0, -1), now: history.past.at(-1)!, future: [history.now, ...history.future] } : history)), []);
  const redo = useCallback(() => setHistory((history) => (history.future.length ? { past: [...history.past, history.now], now: history.future[0]!, future: history.future.slice(1) } : history)), []);

  const setSelected = useCallback((selected: Set<string>) => setHistory((history) => ({ ...history, now: { ...history.now, selected } })), []);

  const rotate = useCallback(
    (keys: Iterable<string>, delta: number) => {
      const set = new Set(keys);
      change((view) => ({ ...view, pages: view.pages.map((p) => (set.has(p.key) ? { ...p, rotation: normalizeQuarter(p.rotation + delta) } : p)) }));
    },
    [change],
  );

  const remove = useCallback(
    (keys: Iterable<string>) => {
      const set = new Set(keys);
      change(({ pages, selected }) => ({ pages: pages.filter((p) => !set.has(p.key)), selected: new Set([...selected].filter((k) => !set.has(k))) }));
    },
    [change],
  );

  const reorder = useCallback(
    (keys: string[]) =>
      change((view) => {
        const byKey = new Map(view.pages.map((p) => [p.key, p]));
        return { ...view, pages: keys.map((k) => byKey.get(k)).filter((p): p is WorkspacePage => !!p) };
      }),
    [change],
  );

  /** Puts copies of pages after the last of them. Copies of all that is selected are selected instead, to go on with them. */
  const duplicate = useCallback(
    (keys: Iterable<string>) => {
      const set = new Set(keys);
      const first = nextCopy.current;
      nextCopy.current += set.size;
      change(({ pages, selected }) => {
        const copies = pages.filter((p) => set.has(p.key)).map((p, i) => ({ ...p, key: `${p.fileId}:${p.pageIndex}+${first + i}` }));
        const isSelection = set.size === selected.size && [...set].every((key) => selected.has(key));
        return { pages: insert(pages, set, copies), selected: isSelection ? new Set(copies.map((p) => p.key)) : selected };
      });
    },
    [change],
  );

  /** Puts a blank page after the last selected one, or at the end. It is as large as the page before it. */
  const addBlank = useCallback(() => {
    const number = nextCopy.current++;
    change((view) => {
      const like = view.pages.findLast((p) => view.selected.has(p.key)) ?? view.pages.at(-1);
      if (!like) return view;
      const page = { ...like, key: `${like.fileId}:${like.pageIndex}+${number}`, isBlank: true };
      return { pages: insert(view.pages, new Set([like.key]), [page]), selected: new Set([page.key]) };
    });
  }, [change]);

  const reset = useCallback(() => change(() => ({ pages: ready.flatMap(pagesFor), selected: new Set() })), [change, ready]);

  const plan = useCallback(
    (list: WorkspacePage[] = pages): { files: FileEntry[]; plan: PagePlanItem[] } => {
      // In file order, whatever the page order: the first file is the one whose bookmarks and forms are kept.
      const used = new Set(list.map((p) => p.fileId));
      const files = ready.filter((e) => used.has(e.id));
      const index = new Map(files.map((e, i) => [e.id, i]));
      return { files, plan: list.map((p) => ({ source: index.get(p.fileId)!, page: p.pageIndex, rotate: p.rotation, ...(p.isBlank && { isBlank: true }) })) };
    },
    [pages, ready],
  );

  const modified = useMemo(() => !isSame(pages, ready.flatMap(pagesFor)), [pages, ready]);

  return { ready, pages, selected, setSelected, rotate, remove, reorder, duplicate, addBlank, reset, undo, redo, canUndo: past.length > 0, canRedo: future.length > 0, plan, modified };
}

export type PageWorkspace = ReturnType<typeof usePageWorkspace>;
