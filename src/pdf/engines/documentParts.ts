/** Document-level parts that pages depend on: layer visibility, form field drawings, page labels. */
import { PDFArray, PDFBool, PDFDict, PDFName, PDFNumber, PDFRef, StandardFonts, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';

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

const drawn = new WeakSet<PDFDocument>();

/**
 * Many forms leave it to the viewer to draw the answers (/NeedAppearances, or
 * fields without /AP). Without the form, nobody draws them: do it now.
 */
export function drawFieldValues(doc: PDFDocument): void {
  const acroForm = doc.catalog.lookup(N('AcroForm'));
  if (!(acroForm instanceof PDFDict) || drawn.has(doc)) return;
  drawn.add(doc);
  const all = acroForm.lookup(N('NeedAppearances')) === PDFBool.True;
  try {
    const form = doc.getForm();
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    for (const field of form.getFields()) {
      try {
        if (all) form.markFieldAsDirty(field.ref);
        if (field.needsAppearancesUpdate()) field.defaultUpdateAppearances(font);
      } catch {
        /* a field that cannot be drawn (e.g. a script the font lacks) stays as it was */
      }
    }
  } catch {
    /* not a readable form */
  }
}

export interface LabelledPage {
  doc: PDFDocument;
  page: number;
}

/** Page labels are stored by position: works out each page's own label, to be written for the new order. */
export function renumberPageLabels(pages: LabelledPage[]): (target: PDFDocument) => void {
  const KEY = N('PageLabels');
  const ranges = new Map<PDFDocument, [number, PDFDict][]>();
  for (const { doc } of pages) {
    if (ranges.has(doc)) continue;
    const list: [number, PDFDict][] = [];
    const seen = new Set<PDFObject>();
    const walk = (node: PDFObject | undefined) => {
      if (!(node instanceof PDFDict) || seen.has(node)) return;
      seen.add(node);
      const nums = array(node, 'Nums');
      for (let i = 0; i + 1 < nums.length; i += 2) {
        const at = nums[i];
        const label = nums[i + 1] instanceof PDFRef ? doc.context.lookup(nums[i + 1] as PDFRef) : nums[i + 1];
        if (at instanceof PDFNumber && label instanceof PDFDict) list.push([at.asNumber(), label]);
      }
      for (const kid of array(node, 'Kids')) walk(kid instanceof PDFRef ? doc.context.lookup(kid) : kid);
    };
    walk(doc.catalog.lookup(KEY));
    ranges.set(doc, list.sort((a, b) => a[0] - b[0]));
  }
  if ([...ranges.values()].every((r) => r.length === 0)) return () => undefined;
  const labels = pages.map(({ doc, page }) => {
    const range = ranges.get(doc)!.findLast(([start]) => start <= page);
    if (!range) return { style: N('D') as PDFObject | undefined, prefix: undefined as PDFObject | undefined, number: page + 1 };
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
