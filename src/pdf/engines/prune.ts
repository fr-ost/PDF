/**
 * Reachability-based clean-up of a document before saving.
 *
 * pdf-lib writes every object it knows about, including objects that are no
 * longer referenced (e.g. pages the user deleted). For privacy that is not
 * acceptable: "deleted" content must really be gone from the output file.
 *
 * This pass walks the object graph from the trailer and severs (replaces by
 * null) every reference that would keep removed content alive:
 *  - page objects that are no longer part of the page tree (outline/link
 *    destinations, annotation /P entries, …), unless the page was replaced
 *    (redaction), in which case references move to the replacement;
 *  - annotations of removed pages (reachable e.g. through the structure tree,
 *    /IRT reply chains or form field /Kids);
 *  - structure tree content of removed pages: marked-content and object
 *    references on those pages, then elements left without content (alt
 *    text, actual text).
 * Link annotations pointing to removed pages, bookmarks that lead only to
 * removed pages and form fields whose widgets lived only on removed pages are
 * dropped. Finally, every unreachable indirect object is deleted.
 */
import { PDFArray, PDFDict, PDFHexString, PDFInvalidObject, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { inherited, lineOf } from '../forms/fields';
import { treeEntries } from './documentParts';

const N = {
  Type: PDFName.of('Type'),
  Page: PDFName.of('Page'),
  Annot: PDFName.of('Annot'),
  Annots: PDFName.of('Annots'),
  Subtype: PDFName.of('Subtype'),
  Widget: PDFName.of('Widget'),
  Rect: PDFName.of('Rect'),
  P: PDFName.of('P'),
  Pg: PDFName.of('Pg'),
  S: PDFName.of('S'),
  K: PDFName.of('K'),
  Kids: PDFName.of('Kids'),
  Parent: PDFName.of('Parent'),
  Dest: PDFName.of('Dest'),
  A: PDFName.of('A'),
  D: PDFName.of('D'),
  GoTo: PDFName.of('GoTo'),
  Outlines: PDFName.of('Outlines'),
  First: PDFName.of('First'),
  Last: PDFName.of('Last'),
  Next: PDFName.of('Next'),
  Prev: PDFName.of('Prev'),
  Count: PDFName.of('Count'),
  PageMode: PDFName.of('PageMode'),
  UseOutlines: PDFName.of('UseOutlines'),
  AcroForm: PDFName.of('AcroForm'),
  Btn: PDFName.of('Btn'),
  Fields: PDFName.of('Fields'),
  CO: PDFName.of('CO'),
  Opt: PDFName.of('Opt'),
  StructTreeRoot: PDFName.of('StructTreeRoot'),
  MCR: PDFName.of('MCR'),
  MCID: PDFName.of('MCID'),
  OBJR: PDFName.of('OBJR'),
  Obj: PDFName.of('Obj'),
};

export interface PruneOptions {
  /** Page refs that existed before editing; their annotations are treated as removed. */
  originalPages?: PDFRef[];
  /** Annotations of pages that were removed or replaced (their page objects may already be gone). */
  removedAnnots?: PDFRef[];
  /** Replaced pages (old → new): references to the old page are redirected to the new one. */
  remapPages?: [PDFRef, PDFRef][];
  /** Structure elements of replaced pages describe content that no longer exists: drop them. */
  replacedPagesAreGone?: boolean;
}

export interface PruneReport {
  removedObjects: number;
}

function isPageDict(obj: PDFObject | undefined): boolean {
  return obj instanceof PDFDict && obj.get(N.Type) === N.Page;
}

function isAnnotDict(obj: PDFObject | undefined): obj is PDFDict {
  return obj instanceof PDFDict && obj.has(N.Subtype) && (obj.get(N.Type) === N.Annot || obj.has(N.Rect));
}

function refKey(ref: PDFRef): string {
  return `${ref.objectNumber} ${ref.generationNumber}`;
}

function annotRefs(page: PDFObject | undefined): PDFRef[] {
  if (!(page instanceof PDFDict)) return [];
  const annots = page.lookup(N.Annots);
  const out: PDFRef[] = [];
  if (annots instanceof PDFArray) for (let i = 0; i < annots.size(); i++) {
    const a = annots.get(i);
    if (a instanceof PDFRef) out.push(a);
  }
  return out;
}

export type DestinationResolver = (dest: PDFObject | undefined) => PDFArray | undefined;

/** Looks up destinations given by name: names in the catalog's /Dests, strings in its /Names tree. */
export function destinationResolver(doc: PDFDocument): DestinationResolver {
  let table: Map<string, PDFObject> | undefined;
  // Names and strings are told apart by the standard, but not by every file.
  const text = (name: PDFObject): string | undefined =>
    name instanceof PDFName ? name.decodeText() : name instanceof PDFString || name instanceof PDFHexString ? String.fromCharCode(...name.asBytes()) : undefined;
  const load = (): Map<string, PDFObject> => {
    const found = new Map<string, PDFObject>();
    const dests = doc.catalog.lookup(PDFName.of('Dests'));
    if (dests instanceof PDFDict) for (const [name, value] of dests.entries()) found.set(text(name)!, value);
    const names = doc.catalog.lookup(PDFName.of('Names'));
    for (const [name, value] of treeEntries(names instanceof PDFDict ? names.lookup(PDFName.of('Dests')) : undefined, 'Names')) {
      const key = text(name);
      if (key !== undefined && !found.has(key)) found.set(key, value);
    }
    return found;
  };
  return (dest) => {
    if (dest instanceof PDFArray) return dest;
    const key = dest && text(dest);
    if (key === undefined) return undefined;
    table ??= load();
    let value: PDFObject | undefined = table.get(key);
    if (value instanceof PDFRef) value = doc.context.lookup(value);
    if (value instanceof PDFDict) value = value.lookup(N.D);
    return value instanceof PDFArray ? value : undefined;
  };
}

/** All bookmarks of a document. Lists in damaged files can lead back to themselves. */
export function eachBookmark(doc: PDFDocument, visit: (item: PDFDict) => void): void {
  const root = doc.catalog.lookup(N.Outlines);
  const seen = new Set<PDFObject>();
  const parents = root instanceof PDFDict ? [root] : [];
  for (const parent of parents) {
    for (let item = parent.lookup(N.First); item instanceof PDFDict && !seen.has(item); item = item.lookup(N.Next)) {
      seen.add(item);
      visit(item);
      parents.push(item);
    }
  }
}

/** Page targeted by a destination or a GoTo action. */
function destinationPage(dict: PDFDict, resolve: DestinationResolver): PDFObject | undefined {
  const dest = resolve(dict.lookup(N.Dest));
  if (dest) return dest.get(0);
  const action = dict.lookup(N.A);
  return action instanceof PDFDict && action.get(N.S) === N.GoTo ? resolve(action.lookup(N.D))?.get(0) : undefined;
}

export function pruneDocument(doc: PDFDocument, options: PruneOptions = {}): PruneReport {
  const ctx = doc.context;
  const pages = doc.getPages();
  const kept = new Set(pages.map((p) => refKey(p.ref)));
  const remap = new Map<string, PDFRef>();
  for (const [from, to] of options.remapPages ?? []) remap.set(refKey(from), to);

  // Original pages that are gone (their objects may still exist, or may be deleted already).
  const removedPages = new Set<string>();
  const removedAnnots = new Set<string>((options.removedAnnots ?? []).map(refKey));
  for (const ref of options.originalPages ?? []) {
    const key = refKey(ref);
    if (kept.has(key) || remap.has(key)) continue;
    removedPages.add(key);
    for (const a of annotRefs(ctx.lookup(ref))) removedAnnots.add(refKey(a));
  }
  // Annotations listed on kept pages always stay, whatever their (possibly wrong) /P says.
  const keptAnnots = new Set<string>();
  for (const page of pages) for (const a of annotRefs(page.node)) keptAnnots.add(refKey(a));

  const isRemovedPageRef = (value: PDFObject | undefined): boolean => {
    if (!(value instanceof PDFRef)) return false;
    const key = refKey(value);
    if (kept.has(key) || remap.has(key)) return false;
    return removedPages.has(key) || isPageDict(ctx.lookup(value));
  };

  const isGonePage = (value: PDFObject | undefined): boolean =>
    isRemovedPageRef(value) || (!!options.replacedPagesAreGone && value instanceof PDFRef && remap.has(refKey(value)));
  const isGoneAnnot = (ref: PDFRef): boolean => {
    const key = refKey(ref);
    if (keptAnnots.has(key)) return false;
    if (removedAnnots.has(key)) return true;
    const target = ctx.lookup(ref);
    return isAnnotDict(target) && isRemovedPageRef(target.get(N.P));
  };
  // 0. Structure tree: content of removed pages, then elements left empty.
  const removedStruct = pruneStructTree(doc, isGonePage, isGoneAnnot);

  /** True for annotations of removed pages and structure elements of removed pages. */
  const isGone = (ref: PDFRef, target: PDFObject | undefined): boolean => {
    const key = refKey(ref);
    if (keptAnnots.has(key)) return false;
    if (removedAnnots.has(key) || removedStruct.has(key)) return true;
    if (isAnnotDict(target) && isRemovedPageRef(target.get(N.P))) return true;
    if (target instanceof PDFDict && target.has(N.S) && target.has(N.K)) {
      const pg = target.get(N.Pg);
      if (isRemovedPageRef(pg)) return true;
      if (options.replacedPagesAreGone && pg instanceof PDFRef && remap.has(refKey(pg))) return true;
    }
    return false;
  };

  // 1. Drop link annotations on kept pages whose target page was removed (buttons stay, without the jump).
  const resolve = destinationResolver(doc);
  for (const page of pages) {
    const annots = page.node.lookup(N.Annots);
    if (!(annots instanceof PDFArray)) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict) || !isRemovedPageRef(destinationPage(annot, resolve))) continue;
      if (annot.get(N.Subtype) !== N.Widget) annots.remove(i);
      else annot.delete(N.A);
    }
  }

  // 2. Drop form fields whose widgets were all on removed pages.
  const removedFields = pruneAcroForm(doc, (ref) => isGone(ref, ctx.lookup(ref)), removedPages.size > 0);

  // 3. Drop bookmarks that lead only to removed pages.
  pruneOutlines(doc, (item) => isRemovedPageRef(destinationPage(item, resolve)));

  // 4. Mark reachable objects, severing references to removed content.
  const reachable = new Set<string>();
  const stack: PDFObject[] = [];
  const visitValue = (value: PDFObject | undefined, set: (v: PDFObject) => void): void => {
    if (value === undefined) return;
    if (value instanceof PDFRef) {
      let ref = value;
      const mapped = remap.get(refKey(ref));
      if (mapped) {
        set(mapped);
        ref = mapped;
      }
      const key = refKey(ref);
      if (reachable.has(key)) return;
      const target = ctx.lookup(ref);
      if ((isPageDict(target) && !kept.has(key)) || removedPages.has(key) || removedFields.has(key) || isGone(ref, target)) {
        set(PDFNull);
        return;
      }
      reachable.add(key);
      if (target !== undefined) stack.push(target);
      return;
    }
    if (value instanceof PDFDict || value instanceof PDFArray || value instanceof PDFStream || value instanceof PDFInvalidObject) stack.push(value);
  };

  // /Encrypt is only present when the document is being encrypted on save
  // (decrypted inputs have it removed by the loader).
  const { Root, Info, Encrypt } = ctx.trailerInfo;
  if (Root) visitValue(Root, () => undefined);
  if (Info) visitValue(Info, () => undefined);
  if (Encrypt) visitValue(Encrypt, () => undefined);

  while (stack.length > 0) {
    const obj = stack.pop()!;
    if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    } else if (obj instanceof PDFDict) {
      for (const [key, value] of obj.entries()) {
        visitValue(value, (v) => obj.set(key, v));
      }
    } else if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) {
        visitValue(obj.get(i), (v) => obj.set(i, v));
      }
    } else if (obj instanceof PDFInvalidObject) {
      // Written back as it was read, so what it refers to must stay as well.
      const bytes = new Uint8Array(obj.sizeInBytes());
      obj.copyBytesInto(bytes, 0);
      for (const m of new TextDecoder('latin1').decode(bytes).matchAll(/(\d+)\s+(\d+)\s+R\b/g)) visitValue(PDFRef.of(Number(m[1]), Number(m[2])), () => undefined);
    }
  }

  // 5. Delete everything that is unreachable.
  let removedObjects = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!reachable.has(refKey(ref))) {
      ctx.delete(ref);
      removedObjects++;
    }
  }
  return { removedObjects };
}

/**
 * Prunes the structure tree bottom-up: content items (marked-content IDs,
 * marked-content and object references) on removed pages are dropped, then
 * elements left without content. An element whose own /Pg page is gone but
 * that still has content on kept pages (a table continuing on the next page)
 * stays, without the /Pg. Returns the removed elements.
 */
function pruneStructTree(doc: PDFDocument, isGonePage: (v: PDFObject | undefined) => boolean, isGoneAnnot: (ref: PDFRef) => boolean): Set<string> {
  const ctx = doc.context;
  const removed = new Set<string>();
  const root = doc.catalog.lookup(N.StructTreeRoot);
  if (!(root instanceof PDFDict)) return removed;
  const visited = new Set<PDFDict>();

  const keepKid = (kid: PDFObject, page: PDFObject | undefined, depth: number): boolean => {
    if (kid instanceof PDFNumber) return !isGonePage(page); // marked-content ID on the element's page
    const target = kid instanceof PDFRef ? ctx.lookup(kid) : kid;
    if (!(target instanceof PDFDict)) return true;
    if (target.has(N.S)) {
      const keep = keepElement(target, page, depth + 1);
      if (!keep && kid instanceof PDFRef) removed.add(refKey(kid));
      return keep;
    }
    const type = target.get(N.Type);
    if (type === N.OBJR || target.has(N.Obj)) {
      const obj = target.get(N.Obj);
      if (obj instanceof PDFRef && isGoneAnnot(obj)) return false;
      return !isGonePage(target.get(N.Pg) ?? page);
    }
    if (type === N.MCR || target.has(N.MCID)) return !isGonePage(target.get(N.Pg) ?? page);
    return true;
  };

  const keepElement = (element: PDFDict, inheritedPage: PDFObject | undefined, depth: number): boolean => {
    if (visited.has(element) || depth > 256) return true;
    visited.add(element);
    const ownPage = element.get(N.Pg);
    const page = ownPage ?? inheritedPage;
    const k = element.get(N.K);
    if (k === undefined) return true; // never had content
    const container = k instanceof PDFRef ? ctx.lookup(k) : k;
    const kids = container instanceof PDFArray ? container.asArray() : [k];
    const kept = kids.filter((kid) => keepKid(kid, page, depth));
    if (kept.length === 0) return false;
    if (kept.length !== kids.length) element.set(N.K, kept.length === 1 ? kept[0]! : ctx.obj(kept));
    if (ownPage !== undefined && isGonePage(ownPage)) element.delete(N.Pg);
    return true;
  };

  const top = root.get(N.K);
  const container = top instanceof PDFRef ? ctx.lookup(top) : top;
  const kids = top === undefined ? [] : container instanceof PDFArray ? container.asArray() : [top];
  const kept = kids.filter((kid) => keepKid(kid, undefined, 0));
  if (kept.length !== kids.length) {
    if (kept.length) root.set(N.K, kept.length === 1 ? kept[0]! : ctx.obj(kept));
    else root.delete(N.K);
  }
  return removed;
}

/** What the buttons of a field stand for may be in a list, one after the other. Buttons that are gone leave it as well. */
export function keepOptions(field: PDFDict, isKept: readonly boolean[]): void {
  const options = field.lookup(N.Opt);
  if (!(options instanceof PDFArray) || options.size() !== isKept.length || inherited(lineOf(field), 'FT') !== N.Btn) return;
  field.set(N.Opt, field.context.obj(options.asArray().filter((_, i) => isKept[i])));
}

/** Returns the removed fields: buttons may still refer to them. */
function pruneAcroForm(doc: PDFDocument, isGoneRef: (ref: PDFRef) => boolean, pagesRemoved: boolean): Set<string> {
  const removed = new Set<string>();
  const acroForm = doc.catalog.lookup(N.AcroForm);
  if (!(acroForm instanceof PDFDict)) return removed;
  // The XFA copy of the form holds the answers of all pages.
  if (pagesRemoved) acroForm.delete(PDFName.of('XFA'));
  const fields = acroForm.lookup(N.Fields);
  if (!(fields instanceof PDFArray)) return removed;
  const ctx = doc.context;

  // Fields of damaged files can contain each other, or be listed twice.
  const known = new Map<PDFDict, boolean>();
  // Returns true if the field node should be kept.
  const pruneNode = (ref: PDFObject | undefined, depth: number): boolean => {
    const keep = keepNode(ref, depth);
    if (!keep && ref instanceof PDFRef) removed.add(refKey(ref));
    return keep;
  };
  const keepNode = (ref: PDFObject | undefined, depth: number): boolean => {
    if (depth > 64) return true;
    if (ref instanceof PDFRef && isGoneRef(ref)) return false;
    const node = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
    if (!(node instanceof PDFDict)) return true;
    const before = known.get(node);
    if (before !== undefined) return before;
    known.set(node, true);
    const kids = node.lookup(N.Kids);
    if (!(kids instanceof PDFArray)) return true;
    if (kids.size() === 0) return true;
    const isKept = kids.asArray().map((kid) => pruneNode(kid, depth + 1));
    keepOptions(node, isKept);
    for (let i = kids.size() - 1; i >= 0; i--) if (!isKept[i]) kids.remove(i);
    known.set(node, kids.size() > 0);
    return kids.size() > 0;
  };

  for (let i = fields.size() - 1; i >= 0; i--) {
    if (!pruneNode(fields.get(i), 0)) fields.remove(i);
  }
  const order = acroForm.lookup(N.CO);
  if (removed.size && order instanceof PDFArray) acroForm.set(N.CO, ctx.obj(order.asArray().filter((ref) => !(ref instanceof PDFRef && removed.has(refKey(ref))))));
  return removed;
}

/** Removes outline items that lead only to removed pages (relinking the lists). */
function pruneOutlines(doc: PDFDocument, leadsToRemovedPage: (item: PDFDict) => boolean): void {
  const ctx = doc.context;
  const rootRef = doc.catalog.get(N.Outlines);
  const root = doc.catalog.lookup(N.Outlines);
  if (!(root instanceof PDFDict)) return;
  let budget = 200_000; // guards against cyclic lists in damaged files

  /**
   * Prunes the children of `parent`. Returns how many remain, how many entries
   * show below `parent` when it is open (its /Count by the spec), and whether
   * anything below it changed.
   */
  const pruneChildren = (parent: PDFDict, parentRef: PDFObject | undefined, depth: number): { kept: number; visible: number; changed: boolean } => {
    const keptItems: PDFRef[] = [];
    const seen = new Set<string>();
    let visible = 0;
    let changed = false;
    let ref = parent.get(N.First);
    while (ref instanceof PDFRef && budget-- > 0 && !seen.has(refKey(ref))) {
      seen.add(refKey(ref));
      const item = ctx.lookup(ref);
      if (!(item instanceof PDFDict)) break;
      const next = item.get(N.Next);
      const sub = depth < 48 ? pruneChildren(item, ref, depth + 1) : { kept: 1, visible: 0, changed: false };
      changed ||= sub.changed;
      const count = item.lookup(N.Count);
      const open = count instanceof PDFNumber && count.asNumber() > 0;
      const children = sub.kept;
      if (leadsToRemovedPage(item)) {
        changed = true;
        if (children > 0) {
          // A section heading with remaining entries: keep it, without the dead link.
          item.delete(N.Dest);
          item.delete(N.A);
          keptItems.push(ref);
          visible += 1 + (open ? sub.visible : 0);
        }
      } else {
        keptItems.push(ref);
        visible += 1 + (open ? sub.visible : 0);
      }
      ref = next;
    }
    keptItems.forEach((r, i) => {
      const item = ctx.lookup(r) as PDFDict;
      if (i > 0) item.set(N.Prev, keptItems[i - 1]!);
      else item.delete(N.Prev);
      if (i < keptItems.length - 1) item.set(N.Next, keptItems[i + 1]!);
      else item.delete(N.Next);
      if (parentRef instanceof PDFRef) item.set(N.Parent, parentRef);
    });
    if (keptItems.length) {
      parent.set(N.First, keptItems[0]!);
      parent.set(N.Last, keptItems[keptItems.length - 1]!);
    } else {
      parent.delete(N.First);
      parent.delete(N.Last);
    }
    // Counts are left as they were unless something below changed (many files
    // carry counts that differ from the spec; viewers rely on them as they are).
    if (changed) {
      const count = parent.lookup(N.Count);
      const closed = count instanceof PDFNumber && count.asNumber() < 0 && parent !== root;
      if (keptItems.length) parent.set(N.Count, PDFNumber.of(closed ? -visible : visible));
      else parent.delete(N.Count);
    }
    return { kept: keptItems.length, visible, changed };
  };

  const remaining = pruneChildren(root, rootRef, 0).kept;
  if (remaining === 0) {
    doc.catalog.delete(N.Outlines);
    if (doc.catalog.lookup(N.PageMode) === N.UseOutlines) doc.catalog.delete(N.PageMode);
  }
}
