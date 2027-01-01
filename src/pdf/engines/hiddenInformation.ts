/**
 * Removes what a document carries besides its visible pages: metadata,
 * bookmarks, attachments, scripts, structure tags, answers of form fields that
 * are on no page, and private data of other programs. Each of these can repeat
 * text that was removed from a page. Digital signatures go as well: they are
 * not valid any more, but their certificates name the person who signed.
 *
 * Whatever viewers need to show the pages and to follow links stays: the names
 * of link targets, page labels and layers.
 */
import { PDFArray, PDFDict, PDFRef, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { getArray, getDict, getName, lookup, name } from '../text/pdfObjects';
import { stripMetadata } from './compress';
import { allDictionaries } from './objects';

const IN_CATALOG = ['OpenAction', 'AA', 'AF', 'Outlines', 'StructTreeRoot', 'MarkInfo', 'Perms', 'DSS', 'Legal', 'Requirements', 'SpiderInfo', 'Threads', 'Collection', 'DPartRoot'];
const ON_PAGES = ['AA', 'AF', 'B', 'DPart', 'StructParents', 'Thumb'];
/** Working copies of drawing programs, and the scripts of 3D models. */
const ANYWHERE = ['PieceInfo', 'OnInstantiate'];

/** Returns removed objects that other parts of the document may still refer to. */
export function removeHiddenInformation(doc: PDFDocument): PDFRef[] {
  const { catalog } = doc;
  stripMetadata(doc);
  for (const key of IN_CATALOG) catalog.delete(name(key));
  if (/^Use(Outlines|Attachments)$/.test(getName(catalog, 'PageMode') ?? '')) catalog.delete(name('PageMode'));
  const names = getDict(catalog, 'Names');
  for (const key of names?.keys() ?? []) if (key !== name('Dests')) names!.delete(key);
  for (const { node } of doc.getPages()) for (const key of ON_PAGES) node.delete(name(key));
  for (const { dict } of allDictionaries(doc)) {
    for (const key of ANYWHERE) dict.delete(name(key));
    if (hasFiles(lookup(dict, 'AF'))) dict.delete(name('AF'));
    if (getDict(dict, 'V')?.has(name('ByteRange'))) dict.delete(name('V'));
    removeScripts(dict);
  }
  getDict(catalog, 'AcroForm')?.delete(name('SigFlags'));
  return [...removePinnedFiles(doc), ...removeUnseenFields(doc)];
}

const isFile = (value: PDFObject | undefined): boolean => value instanceof PDFDict && (value.has(name('EF')) || getName(value, 'Type') === 'Filespec');

/** Whether an entry lists attached files. A font or picture may have the same name. */
const hasFiles = (value: PDFObject | undefined): boolean => (value instanceof PDFArray ? value.asArray().some((_, i) => isFile(value.lookup(i))) : isFile(value));

const isScript = (value: PDFObject | undefined): boolean => value instanceof PDFDict && getName(value, 'S') === 'JavaScript';

/** A script can be the action of a link or button, belong to an event (/AA), or follow another action (/Next). */
function removeScripts(dict: PDFDict): void {
  if (getName(dict, 'S')) dict.delete(name('JS')); // what playing a video runs as well
  const events = getDict(dict, 'AA');
  if (events) {
    removeScripts(events);
    if (events.keys().length === 0) dict.delete(name('AA'));
  }
  removeItems(getArray(dict, 'Next'), isScript);
  for (const key of dict.keys()) if (isScript(dict.lookup(key))) dict.delete(key);
}

/** Files that are pinned to a page, and the note windows that belong to them. */
function removePinnedFiles(doc: PDFDocument): PDFRef[] {
  const isPinned = (annot: PDFDict | undefined): boolean => getName(annot, 'Subtype') === 'FileAttachment';
  return doc.getPages().flatMap(({ node }) =>
    removeItems(getArray(node, 'Annots'), (annot) => annot instanceof PDFDict && (isPinned(annot) || (getName(annot, 'Subtype') === 'Popup' && isPinned(getDict(annot, 'Parent'))))),
  );
}

/** Form fields that are on no page: their answers are in the file, but nobody can see them. */
function removeUnseenFields(doc: PDFDocument): PDFRef[] {
  const onPages = new Set<PDFObject | undefined>();
  for (const { node } of doc.getPages()) {
    const annots = getArray(node, 'Annots');
    annots?.asArray().forEach((_, i) => onPages.add(annots.lookup(i)));
  }
  const removed: PDFRef[] = [];
  const visited = new Set<PDFDict>();
  const isUnseen = (field: PDFObject | undefined): boolean => {
    if (!(field instanceof PDFDict) || visited.has(field)) return false;
    visited.add(field);
    const kids = getArray(field, 'Kids');
    removed.push(...removeItems(kids, isUnseen));
    return !onPages.has(field) && !kids?.size();
  };
  removed.push(...removeItems(getArray(getDict(doc.catalog, 'AcroForm'), 'Fields'), isUnseen));
  return removed;
}

/** Removes the unwanted items of a list, and returns references to them. */
function removeItems(list: PDFArray | undefined, isUnwanted: (item: PDFObject | undefined) => boolean): PDFRef[] {
  const removed: PDFRef[] = [];
  for (let i = (list?.size() ?? 0) - 1; i >= 0; i--) {
    if (!isUnwanted(list!.lookup(i))) continue;
    const item = list!.get(i);
    if (item instanceof PDFRef) removed.push(item);
    list!.remove(i);
  }
  return removed;
}
