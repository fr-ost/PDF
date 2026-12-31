/** The page assembler, with the fonts and character maps that come with the extension. */
import * as engine from '@/pdf/engines/assemble';
import type { PdfSource } from '@/pdf/engines/load';
import { loadCMap, loadFontFile } from './textEngine';

export type { PagePlanItem } from '@/pdf/engines/assemble';

const files = { loadCMap, loadFontFile };

export const assembleInPlace = (sources: PdfSource[], plan: engine.PagePlanItem[], progress?: engine.ProgressFn): Promise<Uint8Array> => engine.assembleInPlace(sources, plan, files, progress);
export const assembleNew = (sources: PdfSource[], plan: engine.PagePlanItem[], progress?: engine.ProgressFn, options?: engine.NewDocumentOptions): Promise<Uint8Array> => engine.assembleNew(sources, plan, files, progress, options);
export const splitDocument = (source: PdfSource, groups: number[][], names: string[], progress?: engine.ProgressFn): Promise<engine.SplitPart[]> => engine.splitDocument(source, groups, names, files, progress);
