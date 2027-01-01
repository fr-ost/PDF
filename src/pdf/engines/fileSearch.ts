/**
 * Looks for words in everything that a PDF stores besides the text its pages
 * show: notes, form fields, links, bookmarks, tags, names, scripts and so on.
 */
import { PDFDict, PDFInvalidObject } from '@cantoo/pdf-lib';
import { pageBytes, pageResources } from '../text/content';
import { getArray, getDict, name } from '../text/pdfObjects';
import { textFinder } from '../textSearch';
import { isPageReadable } from './contentScan';
import { loadPdf, type PdfSource } from './load';
import { StoredTextReader, entriesOf, type Entry, type StoredText, type UnreadData } from './storedText';

export interface SearchWord {
  text: string;
  caseSensitive: boolean;
}

/** Parts of a document that belong to no page. */
export type StoragePlace = 'properties' | 'bookmarks' | 'tags' | 'files' | 'scripts' | 'fields' | 'linkTargets' | 'pageLabels' | 'layers' | 'other';

export interface WordLocations {
  /** Pages with a note, link or form field that holds the word. */
  pages: number[];
  places: StoragePlace[];
}

export interface FileSearchResult {
  /** One entry for each word, in the same order. */
  words: WordLocations[];
  unread: UnreadData[];
}

/** Links and buttons can have these too. They are reported as what they are. */
const PLACE_OF_KEY: Readonly<Record<string, StoragePlace>> = { Dest: 'linkTargets', D: 'linkTargets', JS: 'scripts' };

export async function findInFile(source: PdfSource, words: SearchWord[]): Promise<FileSearchResult> {
  const { doc } = await loadPdf(source);
  const { catalog, context } = doc;
  const names = getDict(catalog, 'Names');
  const pages = doc.getPages().map(({ node }) => node);
  const annotations = pages.map((page) => {
    const annots = getArray(page, 'Annots');
    return (annots?.asArray() ?? []).map((_, i) => annots!.lookup(i)).filter((annot) => annot instanceof PDFDict);
  });

  const finders = words.map(({ text, caseSensitive }) => textFinder(text, { caseSensitive, wholeWord: false }));
  const found = words.map(() => ({ pages: new Set<number>(), places: new Set<StoragePlace>() }));
  const search = (texts: Iterable<StoredText>, where: StoragePlace | number): void => {
    for (const { key, text } of texts) {
      const place = PLACE_OF_KEY[key] ?? where;
      finders.forEach((find, i) => {
        if (find(text).length === 0) return;
        if (typeof place === 'number') found[i]!.pages.add(place);
        else found[i]!.places.add(place);
      });
    }
  };

  const reader = new StoredTextReader(context, [...pages, ...annotations.flat()]);
  const entry = (dict: PDFDict | undefined, key: string): Entry => [key, dict?.get(name(key))];
  search(reader.read([entry(catalog, 'OCProperties')]), 'layers');
  search(reader.read([entry(catalog, 'PageLabels')]), 'pageLabels');
  search(reader.read([entry(catalog, 'StructTreeRoot')]), 'tags');
  search(reader.read([entry(names, 'Dests'), entry(catalog, 'Dests')]), 'linkTargets');
  search(reader.read([entry(catalog, 'Outlines')]), 'bookmarks');
  search(reader.read([entry(names, 'EmbeddedFiles'), entry(catalog, 'AF'), entry(catalog, 'Collection')]), 'files');
  search(reader.read([entry(names, 'JavaScript')]), 'scripts');
  search(reader.read([['Info', context.trailerInfo.Info], entry(catalog, 'Metadata')]), 'properties');
  pages.forEach((page, i) => {
    // The other fields of a group can be on other pages.
    for (const annot of annotations[i]!) search(reader.read(entriesOf(annot), 'Kids'), i);
    search(reader.readMarks(pageBytes(doc, i)), i);
    if (!isPageReadable(doc, i)) reader.unread.add('unknownFormats');
    search(reader.read([entry(pageResources(page), 'Properties')]), i);
  });
  search(reader.read([entry(catalog, 'AcroForm')]), 'fields');
  search(reader.read([catalog, ...pages].flatMap(entriesOf)), 'other');
  // Nothing refers to the object table of an encrypted file, which the library can't parse.
  const objects = context.enumerateIndirectObjects().filter(([, object]) => !(object instanceof PDFInvalidObject));
  search(reader.read(objects.map(([, object]) => ['', object])), 'other');

  return { words: found.map((word) => ({ pages: [...word.pages], places: [...word.places] })), unread: [...reader.unread] };
}
