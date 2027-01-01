/** Opens a redacted file again and looks for what should be gone. */
import type { TaskContext } from '../../hooks/useTask';
import { PdfToolError } from '../../pdf/errors';
import { findOnPage, pageTextItems } from '../../pdf/pageSearch';
import { boxIntersects, textItemGeometry, type RedactionBox } from '../../pdf/redaction';
import { OPS, destroyPdfDocument, openPdfDocument, type PDFPageProxy } from '../../pdf/renderers/pdfjs';
import { textFinder } from '../../pdf/textSearch';
import { runInWorker } from '../../pdf/workers/client';
import type { MarkedWord, RedactionCheck } from './RedactionReport';

export async function checkRedaction(file: { name: string; bytes: Uint8Array }, boxes: RedactionBox[], words: MarkedWord[], { signal, progress }: TaskContext): Promise<RedactionCheck> {
  const areas = { areas: boxes.length, drawnByHand: boxes.some((box) => box.source !== 'search') };
  const pagesWith = words.map(() => new Set<number>());
  // Two words without a clear gap between them look like a longer one, so parts of words count here.
  const finders = words.map(({ text, caseSensitive }) => textFinder(text, { caseSensitive, wholeWord: false }));
  const unreadPages: number[] = [];
  const doc = await openPdfDocument(file.bytes.slice());
  try {
    for (let i = 0; i < doc.numPages; i++) {
      if (signal.aborted) throw new PdfToolError('CANCELLED', 'Cancelled');
      const marked = boxes.filter((box) => box.page === i);
      if (marked.length === 0 && words.length === 0) continue;
      progress(0.9 + (0.07 * i) / doc.numPages, `Checking page ${i + 1}`);
      try {
        const page = await doc.getPage(i + 1);
        if (await hasTextIn(page, marked)) {
          throw new PdfToolError('UNKNOWN', 'Verification failed: some text could still be extracted from a redacted area. The file was not saved. Please report this issue.');
        }
        if (words.length > 0) (await findOnPage(page, OPS, finders)).forEach((matches, k) => matches.length > 0 && pagesWith[k]!.add(i));
      } catch (err) {
        if (marked.length > 0) throw err;
        unreadPages.push(i);
      }
    }
  } finally {
    await destroyPdfDocument(doc);
  }

  if (words.length === 0) return { ...areas, words: [], unread: [], unreadPages };
  progress(0.97, 'Checking hidden information');
  const stored = await runInWorker('findInFile', { source: { name: file.name, bytes: file.bytes.slice() }, words }, { signal });
  return {
    ...areas,
    words: stored.words.map(({ pages, places }, k) => ({ ...words[k]!, pages: [...new Set([...pagesWith[k]!, ...pages])].sort((a, b) => a - b), places })),
    unread: stored.unread,
    unreadPages,
  };
}

async function hasTextIn(page: PDFPageProxy, areas: RedactionBox[]): Promise<boolean> {
  if (areas.length === 0) return false;
  const { transform } = page.getViewport({ scale: 1 });
  const items = await pageTextItems(page);
  return items.some((item) => item.str.trim() && areas.some((area) => boxIntersects(textItemGeometry(item, transform).bbox, area, 0)));
}
