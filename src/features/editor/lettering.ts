/** Words with letters that no font has. The browser draws them with the fonts of the computer, and they become a picture. */
import type { Area, ImageObject, Lettering } from '../../pdf/engines/annotations';
import type { PageFonts } from '../../pdf/text/metrics';
import type { StyleInfo } from '../../pdf/text/model';
import { isBold, isItalic } from './fontChoice';

export interface LetteringLook extends Pick<Lettering, 'font' | 'bold' | 'italic' | 'color'> {
  size: number;
}

/** A finished picture of words. */
export interface DrawnWords {
  assetId: string;
  lettering: Lettering;
  size: number;
  /** Width of the picture, in ems. */
  width: number;
}

/** Looks like the text around it. */
export function lookOf(style: StyleInfo, fonts: PageFonts): LetteringLook {
  const own = fonts.book.get(style.font);
  return { font: own?.mono ? 'Courier' : own?.serif ? 'Times' : 'Helvetica', bold: isBold(style, fonts), italic: isItalic(style, fonts), size: style.size, color: style.color };
}

/** Where the picture goes if its first line begins at a point. */
export const areaAt = ([x, y]: readonly [number, number], { lettering: { left, height, depth }, size, width }: DrawnWords): Area => ({
  x: x + left * size,
  y: y - (height - depth) * size,
  w: width * size,
  h: height * size,
});

/** Font size of a picture as it is now, and where its first line begins. */
export function placeOf({ x, y, h }: ImageObject, { left, height, depth }: Lettering): { size: number; start: [number, number] } {
  const size = h / height;
  return { size, start: [x - left * size, y + (height - depth) * size] };
}

/** As large as it is, unless the page is smaller. */
export function keepInside({ x, y, w, h }: Area, page: { width: number; height: number }): Area {
  const k = Math.min(1, page.width / w, page.height / h);
  return { x: Math.max(0, Math.min(x, page.width - k * w)), y: Math.max(0, Math.min(y, page.height - k * h)), w: k * w, h: k * h };
}
