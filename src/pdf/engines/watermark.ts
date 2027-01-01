/** Text and image watermarks, positioned in display space. */
import { degrees, drawImage, setGraphicsState, type PDFImage } from '@cantoo/pdf-lib';
import { PdfToolError } from '../errors';
import type { EngineFiles } from '../text/session';
import { printable, type LetterPicture } from '../stampText';
import { FONT_ASCENT, type FontFamily } from '../winAnsi';
import type { ProgressFn } from './assemble';
import { clamp, drawOnPage, parseHexColor, sendNewContentToBack } from './drawing';
import { embedImage } from './embedImage';
import { loadPdf, savePdf, type PdfSource } from './load';
import { StampPress } from './stamps';
import { anchorCenters, originForCenter, type Anchor } from '../placement';
export { anchorCenters, originForCenter, rotatedHalfExtents, type Anchor } from '../placement';

export interface WatermarkOptions {
  type: 'text' | 'image';
  text: string;
  /** Stands for the text if it has letters that no font has. */
  picture?: LetterPicture | undefined;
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

export async function addWatermark(source: PdfSource, options: WatermarkOptions, files: Pick<EngineFiles, 'loadFontFile'>, progress: ProgressFn = () => undefined): Promise<Uint8Array> {
  const { doc } = await loadPdf(source);
  const targets = [...new Set(options.pages)].filter((i) => i >= 0 && i < doc.getPageCount());
  if (targets.length === 0) throw new PdfToolError('INVALID_INPUT', 'Select at least one page to watermark.');
  const transparency = doc.context.register(doc.context.obj({ Type: 'ExtGState', ca: clamp(options.opacity, 0.02, 1) }));

  let image: PDFImage | undefined;
  const text = printable(options.text).trim();
  if (options.type === 'text') {
    if (!text) throw new PdfToolError('INVALID_INPUT', 'Enter the watermark text.');
  } else {
    if (!options.image) throw new PdfToolError('INVALID_INPUT', 'Choose an image for the watermark.');
    image = await embedImage(doc, options.image.kind, options.image.bytes);
  }
  const size = clamp(options.fontSize, 4, 500);
  const press = new StampPress(doc, files, { ...options, size, color: parseHexColor(options.color) });
  const stamp = image ? undefined : await press.stamp([options.picture ?? text]);

  targets.forEach((index, n) => {
    drawOnPage(doc, index, (page, sheet) => {
      const w = stamp?.width ?? sheet.width * clamp(options.imageScale, 0.02, 1);
      const h = image ? (w * image.height) / image.width : size * FONT_ASCENT[options.font];
      // Named once per page: the library would add them to the page again for every tile.
      page.pushOperators(setGraphicsState(page.node.newExtGState('GS', transparency)));
      const places = anchorCenters(options.position, { w: sheet.width, h: sheet.height }, { w, h }, options.rotation, options.margin).map(([cx, cy]) => originForCenter(cx, cy, { w, h }, options.rotation));
      stamp?.print(page, places);
      if (image) {
        const name = page.node.newXObject('Image', image.ref);
        for (const [x, y] of places) page.pushOperators(...drawImage(name, { x, y, width: w, height: h, rotate: degrees(options.rotation), xSkew: degrees(0), ySkew: degrees(0) }));
      }
    });
    if (options.layer === 'under') sendNewContentToBack(doc.getPage(index));
    progress((n + 1) / targets.length, `Page ${n + 1} of ${targets.length}`);
  });
  press.finish();
  return savePdf(doc);
}
