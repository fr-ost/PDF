/** Document-level parts that go along with pages: layer visibility, page labels and attached files. */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFObjectCopier, PDFString, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';

const N = (name: string): PDFName => PDFName.of(name);

/**
 * Layers: whether one shows is written in the catalog (/OCProperties). The
 * catalog entry travels with the first copied page, so that it refers to the
 * same copies of the layers as the pages do.
 */
export function carryLayers(src: PDFDocument, pages: number[]): { restore: () => void; addTo: (target: PDFDocument, copies: PDFPage[]) => void } {
  const KEY = N('UniquePdfLayers');
  const properties = src.catalog.get(N('OCProperties'));
  const first = properties === undefined ? undefined : src.getPage(pages[0]!).node;
  if (first) first.set(KEY, properties!);
  return {
    restore: () => void first?.delete(KEY),
    addTo: (target, copies) => {
      if (!first) return;
      const node = copies[0]!.node;
      const copy = node.lookup(KEY);
      node.delete(KEY);
      if (copy instanceof PDFDict) mergeLayers(target, copy);
    },
  };
}

const array = (dict: PDFDict | undefined, key: string): PDFObject[] => {
  const value = dict?.lookup(N(key));
  return value instanceof PDFArray ? value.asArray() : [];
};
const dictIn = (dict: PDFDict, key: string): PDFDict | undefined => {
  const value = dict.lookup(N(key));
  return value instanceof PDFDict ? value : undefined;
};

function mergeLayers(target: PDFDocument, added: PDFDict): void {
  const ctx = target.context;
  const existing = target.catalog.lookup(N('OCProperties'));
  if (!(existing instanceof PDFDict)) {
    target.catalog.set(N('OCProperties'), ctx.register(added));
    return;
  }
  const from = dictIn(added, 'D');
  let into = dictIn(existing, 'D');
  if (!into) {
    into = ctx.obj({});
    existing.set(N('D'), into);
  }
  const append = (dict: PDFDict, key: string, values: PDFObject[]) => {
    if (values.length) dict.set(N(key), ctx.obj([...array(dict, key), ...values]));
  };
  const groups = array(added, 'OCGs');
  // The two files may start from opposite defaults: list the state of each added layer.
  const listed = new Set(array(from, from?.get(N('BaseState')) === N('OFF') ? 'ON' : 'OFF').map(String));
  const startsOff = from?.get(N('BaseState')) === N('OFF');
  const off = groups.filter((g) => listed.has(String(g)) !== startsOff);
  append(existing, 'OCGs', groups);
  append(into, 'OFF', off);
  append(into, 'ON', groups.filter((g) => !off.includes(g)));
  for (const key of ['Order', 'RBGroups', 'Locked', 'AS']) append(into, key, array(from, key));
}

export interface LabelledPage {
  doc: PDFDocument;
  /** None when the page is new. */
  page: number | undefined;
}
interface PageLabel {
  style?: PDFObject | undefined;
  prefix?: PDFObject | undefined;
  number: number;
}

/** Page labels are stored by position: works out each page's own label, to be written for the new order. */
export function renumberPageLabels(pages: LabelledPage[]): (target: PDFDocument) => void {
  const KEY = N('PageLabels');
  const ranges = new Map<PDFDocument, [number, PDFDict][]>();
  for (const { doc } of pages) {
    if (ranges.has(doc)) continue;
    const list: [number, PDFDict][] = [];
    for (const [at, value] of treeEntries(doc.catalog.lookup(KEY), 'Nums')) {
      const label = doc.context.lookup(value);
      if (at instanceof PDFNumber && label instanceof PDFDict) list.push([at.asNumber(), label]);
    }
    ranges.set(doc, list.sort((a, b) => a[0] - b[0]));
  }
  if ([...ranges.values()].every((r) => r.length === 0)) return () => undefined;
  const labels = pages.map(({ doc, page }): PageLabel => {
    if (page === undefined) return { number: 0 };
    const range = ranges.get(doc)!.findLast(([start]) => start <= page);
    if (!range) return { style: N('D'), number: page + 1 };
    const first = range[1].lookup(N('St'));
    return { style: range[1].lookup(N('S')), prefix: range[1].lookup(N('P')), number: (first instanceof PDFNumber ? first.asNumber() : 1) + page - range[0] };
  });
  return (target) => {
    const ctx = target.context;
    const nums: PDFObject[] = [];
    labels.forEach((label, i) => {
      const before = labels[i - 1];
      if (before && String(before.style) === String(label.style) && String(before.prefix) === String(label.prefix) && (label.style === undefined || before.number + 1 === label.number)) return;
      const entry = ctx.obj({});
      if (label.style) entry.set(N('S'), label.style);
      if (label.prefix) entry.set(N('P'), label.prefix);
      if (label.style && label.number !== 1) entry.set(N('St'), PDFNumber.of(label.number));
      nums.push(PDFNumber.of(i), entry);
    });
    target.catalog.set(KEY, ctx.obj({ Nums: nums }));
  };
}

/** The entries of a tree of names or numbers, in their order. Trees of damaged files can contain themselves. */
export function* treeEntries(root: PDFObject | undefined, key: 'Names' | 'Nums'): Generator<[PDFObject, PDFObject]> {
  const seen = new Set<PDFObject>();
  const open = [root];
  while (open.length) {
    const node = open.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const pairs = node.lookup(N(key));
    if (pairs instanceof PDFArray) for (let i = 0; i + 1 < pairs.size(); i += 2) yield [pairs.lookup(i)!, pairs.get(i + 1)];
    const kids = node.lookup(N('Kids'));
    if (kids instanceof PDFArray) open.push(...kids.asArray().map((_, i) => kids.lookup(i)).reverse());
  }
}

/** Adds the files attached to a document to those of another one. */
export function carryAttachments(source: PDFDocument, target: PDFDocument): void {
  const attached = (doc: PDFDocument): [string, PDFObject][] => {
    const names = doc.catalog.lookup(N('Names'));
    const tree = names instanceof PDFDict ? names.lookup(N('EmbeddedFiles')) : undefined;
    return [...treeEntries(tree, 'Names')].flatMap(([name, file]) => (name instanceof PDFString || name instanceof PDFHexString ? [[name.decodeText(), file]] : []));
  };
  const added = attached(source);
  if (!added.length) return;
  const { catalog, context } = target;
  const copier = PDFObjectCopier.for(source.context, context);
  const files = new Map(attached(target));
  for (const [name, file] of added) {
    // Only the name in this list has to be another one. The file itself keeps its name.
    let free = name;
    for (let n = 2; files.has(free); n++) free = `${name} (${n})`;
    files.set(free, copier.copy(file));
  }
  // Readers look names up by their bytes, so the list has to be in this order.
  const list = [...files].map(([name, file]) => ({ name: PDFHexString.fromText(name), file })).sort((a, b) => (a.name.asString() < b.name.asString() ? -1 : 1));
  const existing = catalog.lookup(N('Names'));
  const names = existing instanceof PDFDict ? existing : context.obj({});
  names.set(N('EmbeddedFiles'), context.obj({ Names: list.flatMap(({ name, file }) => [name, file]) }));
  if (names !== existing) catalog.set(N('Names'), names);
}
