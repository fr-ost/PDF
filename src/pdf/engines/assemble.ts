/**
 * The universal page assembler used by Merge, Split, Extract, Reorder,
 * Delete, Rotate and the Organize workspace.
 *
 * A "plan" lists output pages as (source document, page index, extra
 * rotation). Two strategies exist:
 *
 *  - `assembleInPlace` keeps the first source document as the base, so
 *    document-level features (bookmarks, forms, tags, metadata) survive
 *    reordering, rotation and deletion. Pages from other sources are copied
 *    in. Removed pages are pruned from the file completely.
 *  - `assembleNew` builds a fresh document from copied pages. Used for split
 *    parts, extracted pages and merged files.
 *
 * Fields, bookmarks and layers of copied pages come along (see carryForm,
 * carryBookmarks and documentParts).
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, degrees, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { PdfToolError } from '../errors';
import { isRedrawn, textOf } from '../forms/fields';
import { drawAnswers } from '../forms/fill';
import { BundledFonts } from '../text/bundledFonts';
import { FontStore } from '../text/content';
import type { EngineFiles } from '../text/session';
import { addBookmarks, carryBookmarks, pageBookmark } from './carryBookmarks';
import { CarriedForm, carriedWidget, fieldNames, hasFields } from './carryForm';
import { normalizeRotation, pageRotation } from './geometry';
import { inheritAuthorRestrictions, loadPdf, savePdf, type PdfSource } from './load';
import { emptyPage, repeatPage, setPageOrder } from './pageTree';
import { destinationResolver, eachBookmark, pruneDocument, type DestinationResolver } from './prune';
import { carryAttachments, carryLayers, renumberPageLabels, type LabelledPage } from './documentParts';
import { addressCompleter } from './webAddresses';

export interface PagePlanItem {
  /** Index into the sources array. */
  source: number;
  /** 0-based page index within that source. */
  page: number;
  /** Additional clockwise rotation in degrees (multiple of 90). */
  rotate?: number;
  /** An empty page as large as this one, instead of the page itself. */
  isBlank?: boolean;
}

export type ProgressFn = (value: number, label?: string) => void;
const noop: ProgressFn = () => undefined;

function validatePlan(plan: PagePlanItem[], docs: Map<number, PDFDocument>, sources: PdfSource[]): void {
  if (plan.length === 0) throw new PdfToolError('INVALID_INPUT', 'The output would contain no pages.');
  for (const item of plan) {
    const doc = docs.get(item.source);
    const name = sources[item.source]?.name;
    if (!doc) throw new PdfToolError('INVALID_INPUT', 'A page refers to a missing file.');
    if (!Number.isInteger(item.page) || item.page < 0 || item.page >= doc.getPageCount()) {
      throw new PdfToolError('INVALID_INPUT', `Page ${item.page + 1} does not exist.`, name);
    }
  }
}

function applyRotation(page: PDFPage, extra: number | undefined): void {
  if (!extra) return;
  page.setRotation(degrees(normalizeRotation(pageRotation(page) + extra)));
}

async function loadSources(sources: PdfSource[], used: Set<number>, progress: ProgressFn): Promise<Map<number, PDFDocument>> {
  const docs = new Map<number, PDFDocument>();
  let n = 0;
  for (const index of used) {
    const source = sources[index];
    if (!source) throw new PdfToolError('INVALID_INPUT', 'A page refers to a missing file.');
    progress((n / used.size) * 0.4, `Reading ${source.name}`);
    docs.set(index, (await loadPdf(source)).doc);
    n++;
  }
  return docs;
}

/**
 * The pages of the new document, in its order. A page that is needed again
 * shares what it shows with the first one, but its links, notes and fields are
 * its own. `keepsFields`: whether fields stay part of a form.
 */
async function collectPages(target: PDFDocument, plan: PagePlanItem[], docs: Map<number, PDFDocument>, baseIndex: number | undefined, keepsFields: boolean): Promise<PDFPage[]> {
  const pages: PDFPage[] = [];
  const bySource = new Map<number, Map<string, { page: number; places: number[] }>>();
  plan.forEach(({ source, page, isBlank }, place) => {
    const original = docs.get(source)!.getPage(page);
    if (isBlank) {
      pages[place] = emptyPage(target, original);
      return;
    }
    const used = bySource.get(source) ?? new Map<string, { page: number; places: number[] }>();
    bySource.set(source, used);
    // By object: a file may list the same page object twice.
    const key = refKey(original.ref);
    used.set(key, { page, places: [...(used.get(key)?.places ?? []), place] });
  });
  const ownPages = baseIndex === undefined ? [] : [...(bySource.get(baseIndex)?.values() ?? [])].map(({ page }) => target.getPage(page));
  const names = keepsFields ? fieldNames(target, ownPages) : new Set<string>();
  for (const [index, used] of bySource) {
    const source = docs.get(index)!;
    const form = keepsFields ? new CarriedForm(source, target, names) : undefined;
    const uses = [...used.values()];
    const first = index === baseIndex ? ownPages : await copyPages(target, source, uses.map(({ page }) => page), form);
    if (index !== baseIndex) form?.addFields(first);
    uses.forEach(({ places }, i) => (pages[places[0]!] = first[i]!));
    // Fields that several pages show stay together when all of these pages are repeated.
    for (let round = 1; uses.some(({ places }) => places.length > round); round++) {
      const again = uses.flatMap(({ places }, i) => {
        if (places.length <= round) return [];
        const { page, copies } = repeatPage(target, first[i]!);
        form?.repeat(copies);
        return (pages[places[round]!] = page);
      });
      form?.addFields(again);
    }
  }
  return pages;
}

async function copyPages(target: PDFDocument, source: PDFDocument, indices: number[], form: CarriedForm | undefined): Promise<PDFPage[]> {
  const { context } = target;
  const before = context.largestObjectNumber;
  const fields = form?.pack(indices);
  const isolation = isolateForCopy(source, indices);
  const layers = carryLayers(source, indices);
  let pages: PDFPage[];
  try {
    pages = await target.copyPages(source, indices);
  } finally {
    layers.restore();
    isolation.restore();
    fields?.restore();
  }
  layers.addTo(target, pages);
  fields?.unpack(pages);
  // The tags stay behind. Here, their numbers mean the tags of other pages.
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    const dict = ref.objectNumber <= before ? undefined : object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFDict) for (const key of TAG_NUMBERS) dict.delete(key);
  }
  relinkCopiedPages(pages, indices, isolation.replyTargets);
  return pages;
}

/** Where the tags of a page, a drawing or an annotation are, as a number in a table of the document. */
const TAG_NUMBERS = ['StructParents', 'StructParent'].map((k) => PDFName.of(k));

const K = {
  Annots: PDFName.of('Annots'),
  P: PDFName.of('P'),
  IRT: PDFName.of('IRT'),
  Subtype: PDFName.of('Subtype'),
  Link: PDFName.of('Link'),
  Dest: PDFName.of('Dest'),
  A: PDFName.of('A'),
  S: PDFName.of('S'),
  D: PDFName.of('D'),
  GoTo: PDFName.of('GoTo'),
  URI: PDFName.of('URI'),
};

/** Form actions name fields of the source form, which stays behind (with the values typed into them). */
const FORM_ACTIONS = ['ResetForm', 'SubmitForm', 'ImportData', 'Hide'].map((k) => PDFName.of(k));

/** Whether an action, or one that follows it, is about the form. */
function isFormAction(action: PDFObject | undefined, depth = 0): boolean {
  if (action instanceof PDFArray) return Array.from({ length: action.size() }, (_, i) => action.lookup(i)).some((next) => isFormAction(next, depth + 1));
  if (!(action instanceof PDFDict) || depth > 16) return false;
  return FORM_ACTIONS.includes(action.get(K.S) as PDFName) || isFormAction(action.lookup(PDFName.of('Next')), depth + 1);
}

function destArrays(annot: PDFDict): PDFArray[] {
  const out: PDFArray[] = [];
  const dest = annot.lookup(K.Dest);
  if (dest instanceof PDFArray) out.push(dest);
  const action = annot.lookup(K.A);
  if (action instanceof PDFDict && action.get(K.S) === K.GoTo) {
    const d = action.lookup(K.D);
    if (d instanceof PDFArray) out.push(d);
  }
  return out;
}

/**
 * copyPages deep-copies everything reachable from a page. Annotation /P
 * entries, link destinations, reply chains and form trees reach other pages
 * (and through /Parent, the whole page tree with its images), which the
 * pruner then has to throw away: quadratic for "split every page". These
 * references are cut for the copy and restored afterwards; link destinations
 * temporarily hold the source page index, and replies whose comment is on a
 * copied page are remembered by position (see relinkCopiedPages).
 */
interface Isolation {
  restore: () => void;
  /** `${page}:${annotation index}` of a reply → position of the comment it replies to. */
  replyTargets: Map<string, { page: number; index: number }>;
}

const refKey = (ref: PDFRef) => `${ref.objectNumber} ${ref.generationNumber}`;

const nameToArray = (resolve: DestinationResolver, dest: PDFObject | undefined): PDFArray | undefined =>
  dest instanceof PDFArray ? undefined : resolve(dest)?.clone();

function isolateForCopy(src: PDFDocument, pages: number[]): Isolation {
  const indexByRef = new Map<string, number>();
  src.getPages().forEach((p, i) => indexByRef.set(refKey(p.ref), i));
  const undo: (() => void)[] = [];
  const seenAnnots = new Set<PDFDict>();
  const seenArrays = new Set<PDFArray>();
  const annotPosition = new Map<string, { page: number; index: number }>();
  for (const page of pages) {
    const annots = src.getPage(page).node.lookup(K.Annots);
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (ref instanceof PDFRef && !annotPosition.has(refKey(ref))) annotPosition.set(refKey(ref), { page, index: i });
    }
  }
  const replyTargets = new Map<string, { page: number; index: number }>();
  const resolve = destinationResolver(src);
  const complete = addressCompleter(src);
  const swap = (dict: PDFDict, key: PDFName, value: PDFObject | undefined): void => {
    const before = dict.get(key);
    if (before === value) return;
    if (value === undefined) dict.delete(key);
    else dict.set(key, value);
    undo.push(() => (before === undefined ? dict.delete(key) : dict.set(key, before)));
  };
  for (const index of pages) {
    const annots = src.getPage(index).node.lookup(K.Annots);
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict) || seenAnnots.has(annot)) continue;
      seenAnnots.add(annot);
      const irt = annot.get(K.IRT);
      const target = irt instanceof PDFRef ? annotPosition.get(refKey(irt)) : undefined;
      if (target) replyTargets.set(`${index}:${i}`, target);
      for (const [key, value] of Object.entries({ P: undefined, IRT: undefined, ...carriedWidget(annot) })) swap(annot, PDFName.of(key), value);
      const action = annot.lookup(K.A);
      if (isFormAction(action)) swap(annot, K.A, undefined);
      // Named destinations belong to the source document: write out the page they stand for.
      const direct = nameToArray(resolve, annot.lookup(K.Dest));
      if (direct) swap(annot, K.Dest, direct);
      if (action instanceof PDFDict && action.get(K.S) === K.GoTo) {
        const d = nameToArray(resolve, action.lookup(K.D));
        if (d) swap(action, K.D, d);
      }
      // So does what their addresses may lack.
      const address = action instanceof PDFDict && action.get(K.S) === K.URI ? textOf(action.lookup(K.URI)) : undefined;
      if (address !== undefined && complete(address) !== address) swap(action as PDFDict, K.URI, PDFHexString.fromBytes(new TextEncoder().encode(complete(address))));
      for (const arr of destArrays(annot)) {
        if (seenArrays.has(arr)) continue;
        seenArrays.add(arr);
        const first = arr.get(0);
        if (!(first instanceof PDFRef)) continue;
        const target = indexByRef.get(refKey(first));
        if (target === undefined) continue;
        arr.set(0, PDFNumber.of(target));
        undo.push(() => arr.set(0, first));
      }
    }
  }
  return {
    restore: () => {
      for (let i = undo.length - 1; i >= 0; i--) undo[i]!();
    },
    replyTargets,
  };
}

/**
 * Points copied links at the copied pages (links to pages that were not copied
 * are dropped) and reconnects replies to their comments.
 */
function relinkCopiedPages(pages: PDFPage[], sourceIndices: number[], replyTargets: Isolation['replyTargets']): void {
  const byIndex = new Map(sourceIndices.map((index, k) => [index, pages[k]!]));
  const annotation = (page: number, index: number): PDFObject | undefined => {
    const annots = byIndex.get(page)?.node.lookup(K.Annots);
    return annots instanceof PDFArray ? annots.get(index) : undefined;
  };
  // Replies first: positions refer to the annotation arrays as copied.
  for (const [reply, comment] of replyTargets) {
    const [page, index] = reply.split(':').map(Number) as [number, number];
    const ref = annotation(comment.page, comment.index);
    const from = annotation(page, index);
    const dict = from instanceof PDFRef ? pages[0]!.doc.context.lookup(from) : from;
    if (ref instanceof PDFRef && dict instanceof PDFDict) dict.set(K.IRT, ref);
  }
  for (const page of pages) {
    const annots = page.node.lookup(K.Annots);
    if (!(annots instanceof PDFArray)) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annot = annots.lookup(i);
      if (!(annot instanceof PDFDict)) continue;
      annot.set(K.P, page.ref);
      let dead = false;
      for (const arr of destArrays(annot)) {
        const first = arr.get(0);
        if (!(first instanceof PDFNumber)) continue;
        const target = byIndex.get(first.asNumber());
        if (target) arr.set(0, target.ref);
        else {
          arr.set(0, PDFNull);
          dead = true;
        }
      }
      if (dead && annot.get(K.Subtype) === K.Link) annots.remove(i);
    }
  }
}

/**
 * Brings along what belongs to the files themselves: bookmarks, and attached
 * files where all pages come. With titles, the bookmarks go below one for each
 * file. The target can be one of the files, which has its own already.
 */
function bringDocumentParts(target: PDFDocument, plan: PagePlanItem[], docs: Map<number, PDFDocument>, pages: PDFPage[], titles?: readonly string[]): void {
  const bookmarks = [...docs].flatMap(([index, doc]) => {
    if (doc === target) return [];
    const shown = new Map<PDFRef, PDFPage>();
    plan.forEach(({ source, page, isBlank }, place) => {
      if (source !== index || isBlank) return;
      const { ref } = doc.getPage(page);
      if (!shown.has(ref)) shown.set(ref, pages[place]!);
    });
    const isWhole = doc.getPages().every(({ ref }) => shown.has(ref));
    if (isWhole) carryAttachments(doc, target);
    const own = carryBookmarks(doc, target, shown, isWhole);
    const [title, [first]] = [titles?.[index], shown.values()];
    return title === undefined || !first ? own : [pageBookmark(title, first, own)];
  });
  addBookmarks(target, bookmarks);
}

/**
 * Prepares a document whose pages will move: destinations that give a page by
 * its number get the page itself. Returns what makes a document that opens at
 * its first page do so again.
 */
function pinDestinations(doc: PDFDocument): () => void {
  const pages = doc.getPages();
  const resolve = destinationResolver(doc);
  const pin = (dest: PDFObject | undefined): PDFArray | undefined => {
    const list = resolve(dest);
    const number = list?.get(0);
    if (number instanceof PDFNumber) list!.set(0, pages[number.asNumber()]?.ref ?? PDFNull);
    return list;
  };
  const pinIn = (dict: PDFDict): void => {
    pin(dict.lookup(K.Dest));
    const action = dict.lookup(K.A);
    if (action instanceof PDFDict && action.get(K.S) === K.GoTo) pin(action.lookup(K.D));
  };
  for (const page of pages) {
    const annots = page.node.lookup(K.Annots);
    if (annots instanceof PDFArray) for (let i = 0; i < annots.size(); i++) {
      const annot = annots.lookup(i);
      if (annot instanceof PDFDict) pinIn(annot);
    }
  }
  eachBookmark(doc, pinIn);
  const open = doc.catalog.lookup(PDFName.of('OpenAction'));
  const start = pin(open instanceof PDFDict ? (open.get(K.S) === K.GoTo ? open.lookup(K.D) : undefined) : open);
  if (!start || start.get(0) !== pages[0]!.ref) return () => undefined;
  return () => start.set(0, doc.getPage(0).ref);
}

export async function assembleInPlace(sources: PdfSource[], plan: PagePlanItem[], files: EngineFiles, progress: ProgressFn = noop): Promise<Uint8Array> {
  const used = new Set(plan.map((p) => p.source));
  const docs = await loadSources(sources, used, progress);
  validatePlan(plan, docs, sources);

  // The first file, wherever its pages ended up: its bookmarks and forms are the ones that are kept.
  const baseIndex = Math.min(...used);
  const base = docs.get(baseIndex)!;
  const originalPages: PDFRef[] = base.getPages().map((p) => p.ref);
  const labelled: LabelledPage[] = plan.map((item) => ({ doc: docs.get(item.source)!, page: item.isBlank ? undefined : item.page }));
  const setLabels = renumberPageLabels(labelled);

  progress(0.5, 'Arranging pages');
  await drawForms(docs, plan, files, base);
  const setStart = pinDestinations(base);
  const pages = await collectPages(base, plan, docs, baseIndex, true);
  setPageOrder(base, pages.map((p) => p.ref));
  plan.forEach((item, idx) => applyRotation(pages[idx]!, item.rotate));
  setStart();
  setLabels(base);
  bringDocumentParts(base, plan, docs, pages);
  // Pages imported from restricted files bring their restrictions along.
  inheritAuthorRestrictions(base, docs.values());

  progress(0.75, 'Cleaning up');
  pruneDocument(base, { originalPages });
  progress(0.85, 'Saving');
  const out = await savePdf(base);
  progress(1);
  return out;
}

/**
 * A form can leave it to viewers to draw its fields, but only all of them.
 * Where it meets forms that have drawn theirs, this is done here.
 */
async function drawForms(docs: Map<number, PDFDocument>, plan: PagePlanItem[], files: EngineFiles, base?: PDFDocument): Promise<void> {
  const pagesOf = (index: number): Set<number> => new Set(plan.filter(({ source, isBlank }) => source === index && !isBlank).map(({ page }) => page));
  const forms = [...docs].filter(([index, doc]) => [...pagesOf(index)].some((page) => hasFields(doc.getPage(page))));
  if ((base && isRedrawn(base)) || forms.every(([, doc]) => isRedrawn(doc))) return;
  for (const [index, doc] of forms) {
    if (doc === base) continue;
    const bundled = new BundledFonts(files.loadFontFile);
    await drawAnswers(doc, pagesOf(index), new FontStore(files.loadCMap), bundled);
    bundled.finish(doc);
  }
}

export interface NewDocumentOptions {
  /** The pages are only looked at: fields and bookmarks can stay behind. */
  isPreview?: boolean;
  /** What each file is called. Adds a bookmark for each, above its own ones. */
  titles?: readonly string[] | undefined;
}

/** Builds a new document from sources that are loaded, and whose forms are drawn. */
export async function assembleNewFromDocs(docs: Map<number, PDFDocument>, plan: PagePlanItem[], { isPreview = false, titles }: NewDocumentOptions = {}): Promise<PDFDocument> {
  const target = await PDFDocument.create({ updateMetadata: false });
  inheritAuthorRestrictions(target, new Set(plan.map((item) => docs.get(item.source)!)));
  const pages = await collectPages(target, plan, docs, undefined, !isPreview);
  plan.forEach((item, idx) => {
    target.addPage(pages[idx]!);
    applyRotation(pages[idx]!, item.rotate);
  });
  if (!isPreview) bringDocumentParts(target, plan, docs, pages, titles);
  pruneDocument(target);
  return target;
}

export async function assembleNew(sources: PdfSource[], plan: PagePlanItem[], files: EngineFiles, progress: ProgressFn = noop, options?: NewDocumentOptions): Promise<Uint8Array> {
  const used = new Set(plan.map((p) => p.source));
  const docs = await loadSources(sources, used, progress);
  validatePlan(plan, docs, sources);
  progress(0.5, 'Combining pages');
  await drawForms(docs, plan, files);
  const target = await assembleNewFromDocs(docs, plan, options);
  progress(0.85, 'Saving');
  const out = await savePdf(target);
  progress(1);
  return out;
}

export interface SplitPart {
  name: string;
  bytes: Uint8Array;
  pageCount: number;
}

/** Splits one source into several documents, loading the source only once. */
export async function splitDocument(source: PdfSource, groups: number[][], names: string[], files: EngineFiles, progress: ProgressFn = noop): Promise<SplitPart[]> {
  if (groups.length === 0) throw new PdfToolError('INVALID_INPUT', 'Nothing to split.');
  progress(0.02, `Reading ${source.name}`);
  const { doc } = await loadPdf(source);
  const docs = new Map([[0, doc]]);
  const plans = groups.map((group) => group.map((page) => ({ source: 0, page })));
  for (const plan of plans) validatePlan(plan, docs, [source]);
  await drawForms(docs, plans.flat(), files);
  const parts: SplitPart[] = [];
  for (const [i, plan] of plans.entries()) {
    const part = await assembleNewFromDocs(docs, plan);
    parts.push({ name: names[i] ?? `part-${i + 1}.pdf`, bytes: await savePdf(part), pageCount: plan.length });
    progress(0.05 + ((i + 1) / groups.length) * 0.95, `Created ${i + 1} of ${groups.length} files`);
  }
  return parts;
}
