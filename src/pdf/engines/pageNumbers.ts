/** Page numbering ("Page 3 of 10", custom prefixes, positions). */
import { PdfToolError } from '../errors';
import { pageNumber, type NumberFormat, type NumberPosition } from '../pageNumberFormat';
import type { LetterPicture } from '../stampText';
import type { EngineFiles } from '../text/session';
import { FONT_ASCENT, FONT_DESCENT, type FontFamily } from '../winAnsi';
import type { ProgressFn } from './assemble';
import { clamp, drawOnPage, parseHexColor } from './drawing';
import { loadPdf, savePdf, type PdfSource } from './load';
import { StampPress } from './stamps';

export interface PageNumberOptions {
  position: NumberPosition;
  margin: number;
  startNumber: number;
  format: NumberFormat;
  /** A picture stands for a text with letters that no font has. */
  prefix: string | LetterPicture;
  suffix: string | LetterPicture;
  font: FontFamily;
  bold: boolean;
  fontSize: number;
  color: string;
  /** 0-based indices of pages that receive a number, in document order. */
  pages: number[];
}

export async function addPageNumbers(source: PdfSource, options: PageNumberOptions, files: Pick<EngineFiles, 'loadFontFile'>, progress: ProgressFn = () => undefined): Promise<Uint8Array> {
  const { doc } = await loadPdf(source);
  const targets = [...new Set(options.pages)].filter((i) => i >= 0 && i < doc.getPageCount()).sort((a, b) => a - b);
  if (targets.length === 0) throw new PdfToolError('INVALID_INPUT', 'Select at least one page to number.');
  if (!Number.isInteger(options.startNumber) || options.startNumber < 0 || options.startNumber > 1_000_000) {
    throw new PdfToolError('INVALID_INPUT', 'The starting number must be a whole number between 0 and 1,000,000.');
  }
  const size = clamp(options.fontSize, 4, 96);
  const press = new StampPress(doc, files, { ...options, size, italic: false, rotation: 0, color: parseHexColor(options.color) });
  const margin = clamp(options.margin, 0, 200);
  const total = options.startNumber + targets.length - 1;
  const [vertical, horizontal] = options.position.split('-') as ['top' | 'bottom', 'left' | 'center' | 'right'];

  for (const [n, index] of targets.entries()) {
    const label = await press.stamp([options.prefix, pageNumber(options.startNumber + n, total, options.format), options.suffix]);
    drawOnPage(doc, index, (page, sheet) => {
      const { width } = label;
      const x = horizontal === 'left' ? margin : horizontal === 'right' ? sheet.width - margin - width : (sheet.width - width) / 2;
      const y = vertical === 'top' ? sheet.height - margin - size * FONT_ASCENT[options.font] : margin + size * FONT_DESCENT[options.font];
      label.print(page, [[x, y]]);
    });
    progress((n + 1) / targets.length);
  }
  press.finish();
  return savePdf(doc);
}
