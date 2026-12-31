/** Describes fonts for the page, which only knows them by name and by the width of their letters. */
import { substituteFor } from './bundled';
import type { BundledFont } from './bundledFonts';
import type { FontInfo } from './model';
import type { PdfFont } from './pdfFont';

export function describeFont(font: PdfFont): FontInfo {
  const { key, family, bold, italic, serif, mono, ascent, descent, vertical } = font;
  const { id: substitute, isClose } = substituteFor(font);
  return { id: key, family, bold, italic, serif, mono, ascent, descent, widths: font.writableTexts(), substitute, isClose, ...(vertical && { vertical }) };
}

export function describeFace(font: BundledFont): FontInfo {
  const { id, family, bold, italic, serif, mono } = font.face;
  return { id, family, bold, italic, serif, mono, ascent: font.ascent, descent: font.descent, widths: font.writableTexts(), substitute: id, isClose: true, bundled: true };
}
