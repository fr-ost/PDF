/** Shared drawing helpers for tools that add content to existing pages. */
import {
  PDFArray,
  PDFName,
  PDFRef,
  StandardFonts,
  concatTransformationMatrix,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  type PDFDocument,
  type PDFFont,
  type PDFPage,
  type RGB,
} from '@cantoo/pdf-lib';
import { pageBytes } from '../text/content';
import type { FontFamily } from '../winAnsi';
import { looseEnds } from './contentScan';
import { displayToUserMatrix, getPageGeometry, multiplyMatrix, userUnit, type PageGeometry } from './geometry';

/** Runs `draw` with the page's coordinate system set to y-up display space. */
export function withDisplaySpace(page: PDFPage, draw: (g: PageGeometry) => void): void {
  const g = getPageGeometry(page);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...displayToUserMatrix(g)));
  draw(g);
  page.pushOperators(popGraphicsState());
}

/**
 * Runs `draw` on top of a finished page, in y-up display space and printed
 * points, whatever the page is measured in.
 */
export function drawOnPage(doc: PDFDocument, index: number, draw: (page: PDFPage, size: { width: number; height: number }) => void): void {
  const page = doc.getPage(index);
  const g = getPageGeometry(page);
  const unit = userUnit(page);
  closeLooseEnds(doc, index);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...multiplyMatrix([1 / unit, 0, 0, 1 / unit, 0, 0], displayToUserMatrix(g))));
  draw(page, { width: g.width * unit, height: g.height * unit });
  page.pushOperators(popGraphicsState());
}

/** Ends whatever a page leaves open, so that its coordinates do not apply to what is added. */
function closeLooseEnds(doc: PDFDocument, index: number): void {
  const { openScopes, strayRestores, openText } = looseEnds(pageBytes(doc, index));
  const { Contents } = doc.getPage(index).node.normalizedEntries();
  const instructions = (text: string): PDFRef => doc.context.register(doc.context.stream(text));
  if (strayRestores > 0) Contents?.insert(0, instructions('q '.repeat(strayRestores)));
  if (openScopes > 0 || openText) Contents?.push(instructions(`${openText ? 'ET ' : ''}${'Q '.repeat(openScopes)}`));
}

const FONT_VARIANTS: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

export class FontCache {
  private readonly cache = new Map<string, Promise<PDFFont>>();
  constructor(private readonly doc: PDFDocument) {}

  get(family: FontFamily, bold = false, italic = false): Promise<PDFFont> {
    const variants = FONT_VARIANTS[family] ?? FONT_VARIANTS.Helvetica;
    const name: StandardFonts = variants[(bold ? 1 : 0) + (italic ? 2 : 0)] ?? StandardFonts.Helvetica;
    let font = this.cache.get(name);
    if (!font) {
      font = this.doc.embedFont(name);
      this.cache.set(name, font);
    }
    return font;
  }
}

/** How wide a text is at a font size of 1. For a whole text, the library would subtract kerning, which it does not write. */
export const widthOf = (font: PDFFont, text: string): number => [...text].reduce((sum, char) => sum + font.widthOfTextAtSize(char, 1), 0);

export function parseHexColor(hex: string, fallback: RGB = rgb(0, 0, 0)): RGB {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return fallback;
  let h = m[1]!;
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = Number.parseInt(h, 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/**
 * Moves the content stream that pdf-lib created for this page to the start
 * of /Contents so that newly drawn content sits *behind* existing content.
 */
export function sendNewContentToBack(page: PDFPage): void {
  const internal = page as unknown as { contentStreamRef?: PDFRef };
  const ref = internal.contentStreamRef;
  if (!(ref instanceof PDFRef)) return;
  const contents = page.node.normalizedEntries().Contents;
  if (!(contents instanceof PDFArray)) return;
  for (let i = contents.size() - 1; i >= 0; i--) {
    const item = contents.get(i);
    if (item instanceof PDFRef && item.objectNumber === ref.objectNumber && item.generationNumber === ref.generationNumber) {
      contents.remove(i);
      contents.insert(0, ref);
      page.node.set(PDFName.of('Contents'), contents);
      return;
    }
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
