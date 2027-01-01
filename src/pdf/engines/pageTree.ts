/**
 * Rebuilds a document's page tree as a single flat list, in any order.
 *
 * Attributes that pages may inherit from intermediate /Pages nodes
 * (Resources, MediaBox, CropBox, Rotate) are copied onto each page first, so
 * flattening never changes how a page looks.
 */
import { PDFArray, PDFCatalog, PDFDict, PDFInvalidObject, PDFName, PDFNumber, PDFPage, PDFPageLeaf, PDFPageTree, PDFRef, degrees, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { getPageGeometry } from './geometry';

const INHERITABLE = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map((k) => PDFName.of(k));
const PARENT = PDFName.of('Parent');

function pushDownInheritedAttributes(leaf: PDFDict): void {
  for (const key of INHERITABLE) {
    if (leaf.has(key)) continue;
    let node: PDFDict | undefined = leaf;
    const seen = new Set<PDFDict>();
    while (node && !seen.has(node)) {
      seen.add(node);
      const parent: unknown = node.lookup(PARENT);
      node = parent instanceof PDFDict ? parent : undefined;
      if (node?.has(key)) {
        const value = node.get(key);
        if (value !== undefined) leaf.set(key, value instanceof PDFDict || value instanceof PDFArray ? value.clone() : value);
        break;
      }
    }
  }
}

/**
 * Replaces the page tree with exactly `pageRefs`, in that order. Every ref
 * must be a page leaf in this document and must appear at most once.
 */
export function setPageOrder(doc: PDFDocument, pageRefs: PDFRef[]): void {
  const ctx = doc.context;
  const rootRef = doc.catalog.get(PDFName.of('Pages'));
  if (!(rootRef instanceof PDFRef)) throw new Error('Document has no page tree reference.');
  const root = ctx.lookup(rootRef, PDFDict);

  const seen = new Set<string>();
  for (const ref of pageRefs) {
    const key = `${ref.objectNumber} ${ref.generationNumber}`;
    if (seen.has(key)) throw new Error('A page can only appear once in the page tree.');
    seen.add(key);
    const leaf = ctx.lookup(ref, PDFDict);
    pushDownInheritedAttributes(leaf);
  }
  for (const ref of pageRefs) {
    ctx.lookup(ref, PDFDict).set(PARENT, rootRef);
  }
  root.set(PDFName.of('Kids'), ctx.obj(pageRefs));
  root.set(PDFName.of('Count'), PDFNumber.of(pageRefs.length));
  root.delete(PARENT);
  // Now on the pages themselves; left here, pages from other files would inherit them.
  // (Resources stay: viewers also look there for fonts that a damaged page doesn't list.)
  for (const key of ['MediaBox', 'CropBox', 'Rotate']) root.delete(PDFName.of(key));
  invalidatePageCache(doc);
}

/**
 * A page of a document once more. It shares what it shows with the first one,
 * but has links, notes and fields of its own: `copies` tells which is which.
 */
export function repeatPage(doc: PDFDocument, original: PDFPage): { page: PDFPage; copies: Map<PDFDict, PDFDict> } {
  const ctx = doc.context;
  const node = original.node.clone(ctx);
  const page = PDFPage.of(node, ctx.register(node), doc);
  // Tags and article threads lead to one of them only.
  for (const key of ['StructParents', 'B']) node.delete(PDFName.of(key));
  const copies = new Map<PDFDict, PDFDict>();
  const annots = node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return { page, copies };
  const refs = new Map<PDFObject, PDFRef>();
  const list = annots.asArray().map((entry) => {
    const annot = ctx.lookup(entry);
    if (!(annot instanceof PDFDict)) return entry;
    const copy = annot.clone(ctx);
    copies.set(annot, copy);
    refs.set(entry, ctx.register(copy));
    return refs.get(entry)!;
  });
  node.set(PDFName.of('Annots'), ctx.obj(list));
  for (const copy of copies.values()) {
    copy.set(PDFName.of('P'), page.ref);
    copy.delete(PDFName.of('StructParent'));
    for (const key of ['Popup', 'Parent', 'IRT'].map((k) => PDFName.of(k))) {
      const other = refs.get(copy.get(key)!);
      if (other) copy.set(key, other);
    }
  }
  return { page, copies };
}

/** An empty page as large as another one, which can be in another document. */
export function emptyPage(doc: PDFDocument, like: PDFPage): PDFPage {
  const { box: [x0, y0, x1, y1], rotation } = getPageGeometry(like);
  const page = PDFPage.create(doc);
  page.setMediaBox(0, 0, x1 - x0, y1 - y0);
  page.setRotation(degrees(rotation));
  const unit = like.node.lookup(PDFName.of('UserUnit'));
  if (unit instanceof PDFNumber) page.node.set(PDFName.of('UserUnit'), unit);
  return page;
}

/**
 * Makes the library see the pages that viewers see. Viewers take any
 * dictionary without /Kids for a page and any with /Kids for a group of pages,
 * whatever their /Type says; the library goes by /Type and skips the rest,
 * which shifts every page number after it. A page that is listed twice becomes
 * two pages, so that each can be changed on its own.
 */
export function normalizePageTree(doc: PDFDocument): void {
  const ctx = doc.context;
  const [TYPE, KIDS, PAGES] = ['Type', 'Kids', 'Pages'].map((k) => PDFName.of(k)) as [PDFName, PDFName, PDFName];
  const rootRef = ctx.trailerInfo.Root;
  const catalog = ctx.lookup(rootRef);
  if (rootRef instanceof PDFRef && catalog instanceof PDFDict && !(catalog instanceof PDFCatalog) && catalog.has(PAGES)) {
    const fixed = PDFCatalog.fromMapWithContext(new Map(catalog.entries()), ctx);
    fixed.set(TYPE, PDFName.of('Catalog'));
    ctx.assign(rootRef, fixed);
    (doc as unknown as { catalog: PDFCatalog }).catalog = fixed;
  }
  let changed = false;
  const seen = new Set<string>();
  const visit = (value: PDFObject | undefined, parent: PDFRef | undefined): PDFRef | undefined => {
    const target = value instanceof PDFRef ? ctx.lookup(value) : value;
    // Leaving a damaged page out would shift the numbers of all pages after it.
    if (target instanceof PDFInvalidObject) throw new Error('a page cannot be read');
    if (!(target instanceof PDFDict)) return undefined; // a page that no longer exists
    const ref = value instanceof PDFRef ? value : ctx.register(target);
    const kids = target.lookup(KIDS);
    const isNode = kids instanceof PDFArray;
    if (seen.has(ref.toString())) return isNode ? ref : ctx.register(target.clone());
    seen.add(ref.toString());
    const Right = isNode ? PDFPageTree : PDFPageLeaf;
    let dict: PDFDict = target;
    if (!(target instanceof Right) || target.get(TYPE) !== PDFName.of(isNode ? 'Pages' : 'Page')) {
      dict = Right.fromMapWithContext(new Map(target.entries()), ctx);
      dict.set(TYPE, PDFName.of(isNode ? 'Pages' : 'Page'));
      ctx.assign(ref, dict);
      changed = true;
    }
    if (parent && !(dict.lookup(PARENT) instanceof PDFPageTree)) {
      dict.set(PARENT, parent);
      changed = true;
    }
    if (isNode) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.get(i);
        const kidRef = visit(kid, ref);
        if (kidRef && kidRef !== kid) {
          kids.set(i, kidRef);
          changed = true;
        }
      }
    }
    return ref;
  };
  const top = doc.catalog.get(PAGES);
  let ref = visit(top, undefined);
  if (ref && ctx.lookup(ref) instanceof PDFPageLeaf) {
    // /Pages points straight at a single page.
    const node = PDFPageTree.withContext(ctx);
    const page = ref;
    ref = ctx.register(node);
    node.set(KIDS, ctx.obj([page]));
    node.set(PDFName.of('Count'), PDFNumber.of(1));
    ctx.lookup(page, PDFDict).set(PARENT, ref);
    changed = true;
  }
  if (ref && ref !== top) doc.catalog.set(PAGES, ref);
  if (changed) invalidatePageCache(doc);
}

/** pdf-lib caches its page list; it must be refreshed after manual edits. */
export function invalidatePageCache(doc: PDFDocument): void {
  const internal = doc as unknown as { pageCache?: { invalidate?: () => void } };
  internal.pageCache?.invalidate?.();
}
