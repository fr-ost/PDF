/**
 * The elements of a tagged document, which tell programs how to read it aloud.
 * They can repeat the text of a page in their own words, so they have to
 * forget them when that text changes.
 */
import { PDFArray, PDFDict, PDFNumber, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { getArray, getDict, getName, lookup, name } from './pdfObjects';

/** What stands here describes something to look at, not the letters in it. */
const PICTURES = new Set(['Figure', 'Formula']);

/** A stretch of a page or form with a mark that leads to its element. */
export interface MarkedPassage {
  /** The number of the page or form. */
  parents: number;
  mcid: number;
}

/** Removes second versions of these passages from their elements and all that contain them. */
export function forgetText(doc: PDFDocument, passages: readonly MarkedPassage[]): void {
  const root = getDict(doc.catalog, 'StructTreeRoot');
  if (!root || passages.length === 0) return;
  const lists = readLists(getDict(root, 'ParentTree'));
  const seen = new Set<PDFObject>();
  for (const { parents, mcid } of passages) {
    const list = lists.get(parents);
    let element = list && mcid >= 0 && mcid < list.size() ? list.lookup(mcid) : undefined;
    for (; element instanceof PDFDict && element !== root && !seen.has(element); element = lookup(element, 'P')) {
      seen.add(element);
      const type = getName(element, 'S') ?? '';
      const isPicture = PICTURES.has(getName(getDict(root, 'RoleMap'), type) ?? type);
      for (const key of isPicture ? ['ActualText', 'E'] : ['ActualText', 'E', 'Alt']) element.delete(name(key));
    }
  }
}

/** For every page and form with marked passages, the elements these belong to. */
function readLists(tree: PDFDict | undefined): Map<number, PDFArray> {
  const lists = new Map<number, PDFArray>();
  // Nodes that are added on the way are visited as well, each one once.
  const nodes = new Set<PDFObject | undefined>([tree]);
  for (const node of nodes) {
    if (!(node instanceof PDFDict)) continue;
    const entries = getArray(node, 'Nums')?.asArray() ?? [];
    for (let i = 0; i + 1 < entries.length; i += 2) {
      const [key, list] = [node.context.lookup(entries[i]), node.context.lookup(entries[i + 1])];
      if (key instanceof PDFNumber && list instanceof PDFArray) lists.set(key.asNumber(), list);
    }
    for (const kid of getArray(node, 'Kids')?.asArray() ?? []) nodes.add(node.context.lookup(kid));
  }
  return lists;
}
