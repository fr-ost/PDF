/** Web links can leave out the beginning of their address. The document says then how all of them begin. */
import { PDFDict, PDFName, type PDFDocument } from '@cantoo/pdf-lib';
import { textOf } from '../forms/fields';

const [URI, BASE] = ['URI', 'Base'].map((key) => PDFName.of(key)) as [PDFName, PDFName];

/** Completes an address of the document. One that is complete, or that nobody can complete, stays as it is. */
export function addressCompleter(doc: PDFDocument): (address: string) => string {
  const entry = doc.catalog.lookup(URI);
  const base = entry instanceof PDFDict ? textOf(entry.lookup(BASE)) : undefined;
  return (address) => {
    if (!base || /^([a-z][a-z\d+.-]*:|www\.)/i.test(address)) return address;
    try {
      return new URL(address, base).href;
    } catch {
      return address;
    }
  };
}
