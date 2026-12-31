/**
 * Page-level workspace state shared by Rotate, Reorder, Delete, Extract and
 * Organize: an ordered list of page references (file + page index + extra
 * rotation) plus a selection. Nothing here touches PDF bytes.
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
}

function pagesFor(entry: FileEntry): WorkspacePage[] {
  return Array.from({ length: entry.pageCount ?? 0 }, (_, i) => ({ key: `${entry.id}:${i}`, fileId: entry.id, pageIndex: i, rotation: 0 }));
}

export function usePageWorkspace(entries: FileEntry[]) {
  const ready = useMemo(() => entries.filter((e) => e.status === 'ready' && e.kind === 'pdf'), [entries]);
  const readyKey = ready.map((e) => `${e.id}:${e.pageCount}`).join('|');
  const [pages, setPages] = useState<WorkspacePage[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Until the user edits the page list, it always mirrors the file order
  // (files may finish loading in any order).
  const touched = useRef(false);
  // Files whose pages were added already: pages that are missing now were deleted by the user.
  const known = useRef(new Set<string>());

  // Keep pages in sync with the files: add pages of new files, drop pages of removed files.
  useEffect(() => {
    const ids = new Set(ready.map((e) => e.id));
    const added = ready.filter((e) => !known.current.has(e.id));
    known.current = ids;
    // Without files there are no edits to keep: the next files start in their own order.
    if (ids.size === 0) touched.current = false;
    const edited = touched.current;
    setPages((current) => (edited ? [...current.filter((p) => ids.has(p.fileId)), ...added.flatMap(pagesFor)] : ready.flatMap(pagesFor)));
    setSelected((sel) => {
      const next = new Set([...sel].filter((k) => ids.has(k.split(':')[0]!)));
      return next.size === sel.size ? sel : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKey]);

  const rotate = useCallback((keys: Iterable<string>, delta: number) => {
    touched.current = true;
    const set = new Set(keys);
    setPages((list) => list.map((p) => (set.has(p.key) ? { ...p, rotation: normalizeQuarter(p.rotation + delta) } : p)));
  }, []);

  const remove = useCallback((keys: Iterable<string>) => {
    touched.current = true;
    const set = new Set(keys);
    setPages((list) => list.filter((p) => !set.has(p.key)));
    setSelected((sel) => new Set([...sel].filter((k) => !set.has(k))));
  }, []);

  const reorder = useCallback((keys: string[]) => {
    touched.current = true;
    setPages((list) => {
      const byKey = new Map(list.map((p) => [p.key, p]));
      return keys.map((k) => byKey.get(k)).filter((p): p is WorkspacePage => !!p);
    });
  }, []);

  const reset = useCallback(() => {
    touched.current = false;
    setPages(ready.flatMap(pagesFor));
    setSelected(new Set());
  }, [ready]);

  const plan = useCallback(
    (list: WorkspacePage[] = pages): { files: FileEntry[]; plan: PagePlanItem[] } => {
      // In file order, whatever the page order: the first file is the one whose bookmarks and forms are kept.
      const used = new Set(list.map((p) => p.fileId));
      const files = ready.filter((e) => used.has(e.id));
      const index = new Map(files.map((e, i) => [e.id, i]));
      return { files, plan: list.map((p) => ({ source: index.get(p.fileId)!, page: p.pageIndex, rotate: p.rotation })) };
    },
    [pages, ready],
  );

  const modified = useMemo(() => {
    const original = ready.flatMap(pagesFor);
    return original.length !== pages.length || pages.some((p, i) => p.key !== original[i]?.key || p.rotation !== 0);
  }, [pages, ready]);

  return { ready, pages, selected, setSelected, rotate, remove, reorder, reset, plan, modified };
}

export type PageWorkspace = ReturnType<typeof usePageWorkspace>;
