/**
 * Bookmarks of files whose pages go into another document.
 *
 * Those that lead to a page that comes along are written again, below the same
 * headings. From a file with all its pages the others come too: headings, web
 * addresses, links to other files.
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFObjectCopier, PDFRef, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { getPageGeometry } from './geometry';
import { destinationResolver } from './prune';

const N = (key: string): PDFName => PDFName.of(key);
const OUTLINES = N('Outlines');
const [FIRST, LAST, NEXT, COUNT] = [N('First'), N('Last'), N('Next'), N('Count')];

/** Actions that do the same in any document. Scripts are about the one they come from. */
const ACTIONS = ['URI', 'GoToR', 'Launch', 'Named'].map(N);
/** Lists inside lists. Damaged files can have any number of them. */
const MAX_DEPTH = 200;

interface Bookmark {
  /** Its title, colour and letters. */
  look: Record<string, PDFObject>;
  /** The page it leads to, and where on the page. */
  page: PDFRef | undefined;
  place: PDFObject[];
  action: PDFDict | undefined;
  /** Not every file says so. */
  isOpen: boolean | undefined;
  below: Bookmark[];
}
/** A bookmark for the new document, but for its place in the list. */
export interface NewBookmark {
  entries: Record<string, PDFObject>;
  isOpen: boolean | undefined;
  below: NewBookmark[];
}

const values = (list: PDFArray): PDFObject[] => list.asArray().map((_, i) => list.lookup(i) ?? PDFNull);
const countOf = (item: PDFDict): number => {
  const count = item.lookup(COUNT);
  return count instanceof PDFNumber ? count.asNumber() : 0;
};

function readBookmarks(doc: PDFDocument): Bookmark[] {
  const pages = doc.getPages();
  const resolve = destinationResolver(doc);
  const seen = new Set<PDFDict>();
  const list = (parent: PDFDict, depth: number): Bookmark[] => {
    const found: Bookmark[] = [];
    if (depth > MAX_DEPTH) return found;
    for (let item = parent.lookup(FIRST); item instanceof PDFDict && !seen.has(item); item = item.lookup(NEXT)) {
      seen.add(item);
      const look: Bookmark['look'] = {};
      for (const key of ['Title', 'F']) {
        const value = item.lookup(N(key));
        if (value) look[key] = value;
      }
      const color = item.lookup(N('C'));
      if (color instanceof PDFArray) look.C = doc.context.obj(values(color));
      const action = item.lookup(N('A'));
      const kind = action instanceof PDFDict ? action.get(N('S')) : undefined;
      const dest = resolve(item.lookup(N('Dest'))) ?? (action instanceof PDFDict && kind === N('GoTo') ? resolve(action.lookup(N('D'))) : undefined);
      const page = dest?.get(0);
      found.push({
        look,
        page: page instanceof PDFNumber ? pages[page.asNumber()]?.ref : page instanceof PDFRef ? page : undefined,
        place: dest ? values(dest).slice(1) : [],
        action: action instanceof PDFDict && ACTIONS.includes(kind as PDFName) ? action : undefined,
        isOpen: countOf(item) ? countOf(item) > 0 : undefined,
        below: list(item, depth + 1),
      });
    }
    return found;
  };
  const root = doc.catalog.lookup(OUTLINES);
  return root instanceof PDFDict ? list(root, 0) : [];
}

/** Read once, also for a file that is split into many. */
const known = new WeakMap<PDFDocument, Bookmark[]>();

/** The bookmarks of a file for a document with these of its pages. `isWhole`: these are all. */
export function carryBookmarks(source: PDFDocument, target: PDFDocument, shown: ReadonlyMap<PDFRef, PDFPage>, isWhole: boolean): NewBookmark[] {
  let bookmarks = known.get(source);
  if (!bookmarks) known.set(source, (bookmarks = readBookmarks(source)));
  const copier = PDFObjectCopier.for(source.context, target.context);
  const copyAction = (action: PDFDict): PDFObject => {
    const own = action.clone(source.context);
    own.delete(NEXT);
    return copier.copy(own);
  };
  const carry = (list: Bookmark[]): NewBookmark[] =>
    list.flatMap(({ look, page, place, action, isOpen, below }) => {
      const kept = carry(below);
      const to = page && shown.get(page);
      if (!to && !kept.length && !isWhole) return [];
      const entries = { ...look };
      if (to) entries.Dest = target.context.obj([to.ref, ...place]);
      else if (action) entries.A = copyAction(action);
      return [{ entries, isOpen, below: kept }];
    });
  return carry(bookmarks);
}

/** A bookmark that leads to the top of a page, without changing the zoom. */
export function pageBookmark(title: string, page: PDFPage, below: NewBookmark[]): NewBookmark {
  const { box: [x0, y0, x1, y1], rotation } = getPageGeometry(page);
  const [left, top] = [rotation < 180 ? x0 : x1, rotation === 0 || rotation === 270 ? y1 : y0];
  return { entries: { Title: PDFHexString.fromText(title), Dest: page.doc.context.obj([page.ref, 'XYZ', left, top, null]) }, isOpen: false, below };
}

/** Adds bookmarks after those that the document has. */
export function addBookmarks(doc: PDFDocument, bookmarks: NewBookmark[]): void {
  if (!bookmarks.length) return;
  const { context, catalog } = doc;

  const write = (list: NewBookmark[], parent: PDFRef, before?: PDFRef): { first: PDFRef; last: PDFRef; visible: number } => {
    const refs = list.map(() => context.nextRef());
    let visible = list.length;
    list.forEach(({ entries, isOpen, below }, i) => {
      const [previous, next] = [refs[i - 1] ?? before, refs[i + 1]];
      const item = context.obj({ ...entries, Parent: parent, ...(previous && { Prev: previous }), ...(next && { Next: next }) });
      context.assign(refs[i]!, item);
      if (!below.length) return;
      const inside = write(below, refs[i]!);
      item.set(FIRST, inside.first);
      item.set(LAST, inside.last);
      if (isOpen !== undefined) item.set(COUNT, PDFNumber.of(isOpen ? inside.visible : -inside.visible));
      if (isOpen) visible += inside.visible;
    });
    return { first: refs[0]!, last: refs.at(-1)!, visible };
  };

  const existing = catalog.lookup(OUTLINES);
  const root = existing instanceof PDFDict ? existing : context.obj({ Type: 'Outlines' });
  const entry = catalog.get(OUTLINES);
  const rootRef = existing instanceof PDFDict && entry instanceof PDFRef ? entry : context.register(root);
  catalog.set(OUTLINES, rootRef);

  // Found by following the list: what damaged files say about its end is not always true.
  let last: { ref: PDFRef; item: PDFDict } | undefined;
  let visible = 0;
  const seen = new Set<PDFRef>();
  for (let ref = root.get(FIRST); ref instanceof PDFRef && !seen.has(ref); ref = last.item.get(NEXT)) {
    const item = context.lookup(ref);
    if (!(item instanceof PDFDict)) break;
    seen.add(ref);
    last = { ref, item };
    visible += 1 + Math.max(0, countOf(item));
  }
  const added = write(bookmarks, rootRef, last?.ref);
  if (last) last.item.set(NEXT, added.first);
  else root.set(FIRST, added.first);
  root.set(LAST, added.last);
  root.set(COUNT, PDFNumber.of(visible + added.visible));
}
