/**
 * The elements of a tagged document, which tell programs how to read it aloud.
 * They can repeat the text of a page in their own words, so they have to
 * forget them when that text changes.
 */
import { PDFArray, PDFDict, PDFNumber, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { getArray, getDict, getName, lookup, name } from './pdfObjects';

/** What stands here describes something to look at, not the letters in it. */
const PICTURES = new Set(['Figure', 'Formula']);

export class StructureTree {
  private readonly root: PDFDict | undefined;
  private lists: Map<number, PDFArray> | undefined;

  constructor(doc: PDFDocument) {
    this.root = getDict(doc.catalog, 'StructTreeRoot');
  }

  /** Removes second versions of a passage from its element and all that contain it. `parents` is the number of the page or form it is on. */
  forgetText(parents: number, passage: number): void {
    this.lists ??= this.readLists();
    const list = this.lists.get(parents);
    let element = list && passage >= 0 && passage < list.size() ? list.lookup(passage) : undefined;
    for (const seen = new Set<PDFObject>(); element instanceof PDFDict && element !== this.root && !seen.has(element); element = lookup(element, 'P')) {
      seen.add(element);
      const type = getName(element, 'S') ?? '';
      const isPicture = PICTURES.has(getName(getDict(this.root, 'RoleMap'), type) ?? type);
      for (const key of isPicture ? ['ActualText', 'E'] : ['ActualText', 'E', 'Alt']) element.delete(name(key));
    }
  }

  /** For every page and form with marked passages, the elements these belong to. */
  private readLists(): Map<number, PDFArray> {
    const lists = new Map<number, PDFArray>();
    // Nodes that are added on the way are visited as well, each one once.
    const nodes = new Set<PDFObject | undefined>([getDict(this.root, 'ParentTree')]);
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
}
