/**
 * Page range parsing and validation.
 *
 * Accepted syntax (1-based page numbers, case-insensitive):
 *   "5"          single page
 *   "1-3"        inclusive range
 *   "8-"         page 8 to the end      "-4"  first page to 4
 *   "3-last"     "last"/"end" mean the final page
 *   "odd" / "even"
 * Items are separated by commas or semicolons. Each item becomes one group,
 * which the split tool uses as one output file.
 */
export type RangeParseResult =
  | { ok: true; groups: number[][]; pages: number[] }
  | { ok: false; error: string };

const ITEM_SEPARATOR = /[,;]+/;

function parseBound(token: string, pageCount: number): number | null {
  const t = token.trim().toLowerCase();
  if (t === 'last' || t === 'end') return pageCount;
  if (!/^\d+$/.test(t)) return null;
  return Number.parseInt(t, 10);
}

export function parsePageRanges(input: string, pageCount: number): RangeParseResult {
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    return { ok: false, error: 'The document has no pages.' };
  }
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Enter at least one page or range, for example “1-3, 5”.' };

  const groups: number[][] = [];
  // Spaces around a dash are fine ("1 - 3"); spaces between numbers separate
  // items ("1 5" means pages 1 and 5, never page 15).
  const items = trimmed
    .split(ITEM_SEPARATOR)
    .flatMap((part) => part.replace(/\s*-\s*/g, '-').trim().split(/\s+/));
  for (const rawItem of items) {
    const item = rawItem.trim().toLowerCase();
    if (!item) continue;

    if (item === 'odd' || item === 'even') {
      const group: number[] = [];
      for (let p = item === 'odd' ? 1 : 2; p <= pageCount; p += 2) group.push(p - 1);
      if (group.length === 0) return { ok: false, error: `This document has no ${item} pages.` };
      groups.push(group);
      continue;
    }

    const dash = item.indexOf('-');
    if (dash === -1) {
      const page = parseBound(item, pageCount);
      if (page === null) return { ok: false, error: `“${rawItem.trim()}” is not a valid page number.` };
      if (page < 1 || page > pageCount) return { ok: false, error: outOfRange(page, pageCount) };
      groups.push([page - 1]);
      continue;
    }

    if (item.indexOf('-', dash + 1) !== -1) {
      return { ok: false, error: `“${rawItem.trim()}” is not a valid range. Use a format like 2-5.` };
    }
    const startToken = item.slice(0, dash);
    const endToken = item.slice(dash + 1);
    const start = startToken === '' ? 1 : parseBound(startToken, pageCount);
    const end = endToken === '' ? pageCount : parseBound(endToken, pageCount);
    if (start === null || end === null) {
      return { ok: false, error: `“${rawItem.trim()}” is not a valid range. Use a format like 2-5.` };
    }
    if (start < 1 || start > pageCount) return { ok: false, error: outOfRange(start, pageCount) };
    if (end < 1 || end > pageCount) return { ok: false, error: outOfRange(end, pageCount) };
    const group: number[] = [];
    if (start <= end) for (let p = start; p <= end; p++) group.push(p - 1);
    else for (let p = start; p >= end; p--) group.push(p - 1);
    groups.push(group);
  }

  if (groups.length === 0) return { ok: false, error: 'Enter at least one page or range, for example “1-3, 5”.' };
  return { ok: true, groups, pages: uniqueInOrder(groups.flat()) };
}

function outOfRange(page: number, pageCount: number): string {
  return `Page ${page} doesn’t exist — this document has ${pageCount} page${pageCount === 1 ? '' : 's'}.`;
}

export function uniqueInOrder(values: number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const v of values) {
    if (!seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

/** Joins neighbouring pages, counting up or down, in the given order: 0-based [2, 1, 0, 4] → "3-1" (3 pages), "5" (1 page). */
function pageRuns(indices: number[]): { text: string; count: number }[] {
  const pages = uniqueInOrder(indices);
  const runs: { text: string; count: number }[] = [];
  for (let i = 0; i < pages.length; ) {
    const start = pages[i]!;
    const step = pages[i + 1] === start - 1 ? -1 : 1;
    let count = 1;
    while (pages[i + count] === start + step * count) count++;
    runs.push({ text: count === 1 ? `${start + 1}` : `${start + 1}-${start + step * (count - 1) + 1}`, count });
    i += count;
  }
  return runs;
}

/** Formats 0-based page indices as a compact 1-based range string in the given order ("1-3, 5"). */
export function formatPageList(indices: number[]): string {
  return pageRuns(indices).map((run) => run.text).join(', ');
}

/** The same for a file name: "1-3_5". Of a long list only the first numbers are named: "1_3_5_7_9-and-45-more". */
export function pageListForName(indices: number[]): string {
  const runs = pageRuns(indices);
  const all = runs.map((run) => run.text).join('_');
  if (all.length <= 23) return all;
  let list = '';
  let rest = runs.reduce((n, run) => n + run.count, 0);
  for (const { text, count } of runs) {
    const longer = list ? `${list}_${text}` : text;
    if (list && longer.length > 9) break;
    list = longer;
    rest -= count;
  }
  return `${list}-and-${rest}-more`;
}

export type SplitMode =
  | { kind: 'every-page' }
  | { kind: 'ranges'; ranges: string }
  | { kind: 'split-before'; pages: number[] }
  | { kind: 'fixed-size'; size: number };

/** Computes the page groups (one per output file) for a split operation. */
export function computeSplitGroups(mode: SplitMode, pageCount: number): RangeParseResult {
  switch (mode.kind) {
    case 'every-page': {
      const groups = Array.from({ length: pageCount }, (_, i) => [i]);
      return { ok: true, groups, pages: groups.flat() };
    }
    case 'ranges':
      return parsePageRanges(mode.ranges, pageCount);
    case 'fixed-size': {
      if (!Number.isInteger(mode.size) || mode.size < 1) return { ok: false, error: 'Pages per file must be a whole number of at least 1.' };
      const groups: number[][] = [];
      for (let start = 0; start < pageCount; start += mode.size) {
        groups.push(Array.from({ length: Math.min(mode.size, pageCount - start) }, (_, i) => start + i));
      }
      return { ok: true, groups, pages: groups.flat() };
    }
    case 'split-before': {
      const cuts = uniqueInOrder(mode.pages.filter((p) => p > 0 && p < pageCount)).sort((a, b) => a - b);
      if (cuts.length === 0) return { ok: false, error: 'Select at least one page (other than the first) where a new file should start.' };
      const groups: number[][] = [];
      let start = 0;
      for (const cut of [...cuts, pageCount]) {
        groups.push(Array.from({ length: cut - start }, (_, i) => start + i));
        start = cut;
      }
      return { ok: true, groups, pages: groups.flat() };
    }
  }
}
