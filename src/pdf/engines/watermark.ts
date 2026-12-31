/** Text and image watermarks, positioned in display space. */
import { degrees, drawImage, setGraphicsState, type PDFImage } from '@cantoo/pdf-lib';
import { PdfToolError } from '../errors';
import { FONT_ASCENT, toWinAnsi, type FontFamily } from '../winAnsi';
import type { ProgressFn } from './assemble';
import { FontCache, clamp, drawOnPage, parseHexColor, sendNewContentToBack } from './drawing';
import { loadPdf, savePdf, type PdfSource } from './load';
import { anchorCenters, originForCenter, type Anchor } from '../placement';
export { anchorCenters, originForCenter, rotatedHalfExtents, type Anchor } from '../placement';

export interface WatermarkOptions {
  type: 'text' | 'image';
  text: string;
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  fontSize: number;
  color: string;
  image?: { kind: 'png' | 'jpeg'; bytes: Uint8Array };
  /** Image width as a fraction of the page width. */
  imageScale: number;
  opacity: number;
  /** Counter-clockwise rotation in degrees. */
  rotation: number;
  position: Anchor | 'tile';
  layer: 'over' | 'under';
  /** Distance from the page edges, in points. */
  margin: number;
  /** 0-based page indices to watermark. */
  pages: number[];
}

export async function addWatermark(source: PdfSource, options: WatermarkOptions, progress: ProgressFn = () => undefined): Promise<Uint8Array> {
  const { doc } = await loadPdf(source);
  const targets = [...new Set(options.pages)].filter((i) => i >= 0 && i < doc.getPageCount());
  if (targets.length === 0) throw new PdfToolError('INVALID_INPUT', 'Select at least one page to watermark.');
  const transparency = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: clamp(options.opacity, 0.02, 1) }));

  const fonts = new FontCache(doc);
  let image: PDFImage | undefined;
  const text = toWinAnsi(options.text.replace(/\s*\n\s*/g, ' ')).trim();
  if (options.type === 'text') {
    if (!text) throw new PdfToolError('INVALID_INPUT', 'Enter the watermark text.');
  } else {
    if (!options.image) throw new PdfToolError('INVALID_INPUT', 'Choose an image for the watermark.');
    image = options.image.kind === 'png' ? await doc.embedPng(options.image.bytes) : await doc.embedJpg(options.image.bytes);
  }
  const font = await fonts.get(options.font, options.bold, options.italic);
  const color = parseHexColor(options.color);
  const size = clamp(options.fontSize, 4, 500);
  const rotate = degrees(options.rotation);

  targets.forEach((index, n) => {
    drawOnPage(doc, index, (page, sheet) => {
      const w = image ? sheet.width * clamp(options.imageScale, 0.02, 1) : font.widthOfTextAtSize(text, size);
      const h = image ? (w * image.height) / image.width : size * FONT_ASCENT[options.font];
      // Named once per page: the library would add them to the page again for every tile.
      page.pushOperators(setGraphicsState(page.node.newExtGState('GS', transparency)));
      const imageName = image && page.node.newXObject('Image', image.ref);
      if (!image) page.setFont(font);
      for (const [cx, cy] of anchorCenters(options.position, { w: sheet.width, h: sheet.height }, { w, h }, options.rotation, options.margin)) {
        const [x, y] = originForCenter(cx, cy, { w, h }, options.rotation);
        if (imageName) page.pushOperators(...drawImage(imageName, { x, y, width: w, height: h, rotate, xSkew: degrees(0), ySkew: degrees(0) }));
        else page.drawText(text, { x, y, size, color, rotate });
      }
    });
    if (options.layer === 'under') sendNewContentToBack(doc.getPage(index));
    progress((n + 1) / targets.length, `Page ${n + 1} of ${targets.length}`);
  });
  return savePdf(doc);
}
