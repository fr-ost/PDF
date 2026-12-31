/** Shared set-up for tests of the text editor's engine. */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PDFDocument } from '@cantoo/pdf-lib';
import type { CMapLoader } from '@/pdf/text/cmap';
import { FontStore, readPageContent, type PageContent } from '@/pdf/text/content';

export const loadCMap: CMapLoader = async (name) =>
  new Uint8Array(await readFile(resolve(import.meta.dirname, `../../public/vendor/pdfjs/cmaps/${name}.bcmap`)));

export const readContent = (doc: PDFDocument, pageIndex = 0): Promise<PageContent> => readPageContent(doc, pageIndex, new FontStore(loadCMap));

/** The fonts that come with Unique PDF, read from the project. */
export const loadFontFile = async (file: string): Promise<Uint8Array> => new Uint8Array(await readFile(resolve(import.meta.dirname, `../../public/fonts/${file}`)));
