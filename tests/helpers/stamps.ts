/** Watermarks and page numbers, with the fonts that come with the extension. */
import type { PdfSource } from '@/pdf/engines/load';
import * as numbers from '@/pdf/engines/pageNumbers';
import * as watermarks from '@/pdf/engines/watermark';
import { loadCMap, loadFontFile } from './textEngine';

const files = { loadCMap, loadFontFile };

export const addWatermark = (source: PdfSource, options: watermarks.WatermarkOptions): Promise<Uint8Array> => watermarks.addWatermark(source, options, files);
export const addPageNumbers = (source: PdfSource, options: numbers.PageNumberOptions): Promise<Uint8Array> => numbers.addPageNumbers(source, options, files);
