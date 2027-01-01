/** Opens pages for editing, changes their text and reads the saved result back. */
import { PDFDocument, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import { BundledFonts } from '@/pdf/text/bundledFonts';
import { FontStore, type PageContent } from '@/pdf/text/content';
import { describeBlock, imageId } from '@/pdf/text/describe';
import { layoutText, type TextBlock } from '@/pdf/text/layout';
import type { BlockChange, BlockEdit, BlockInfo, EditedChar, ImageChange, PageChanges, StyleInfo } from '@/pdf/text/model';
import { changePage } from '@/pdf/text/rewrite';
import { followContents } from '@/pdf/notes/follow';
import { NoteReader } from '@/pdf/notes/read';
import { getPageGeometry } from '@/pdf/engines/geometry';
import { helvetica, rawPdf, type RawPage } from './rawPdf';
import { loadCMap, loadFontFile, readContent } from './textEngine';

export interface OpenPage {
  doc: PDFDocument;
  content: PageContent;
  blocks: TextBlock[];
  infos: BlockInfo[];
}

export async function openPage(doc: PDFDocument, index = 0): Promise<OpenPage> {
  const content = await readContent(doc, index);
  const blocks = layoutText(content, getPageGeometry(doc.getPage(index)).box);
  return { doc, content, blocks, infos: blocks.map(describeBlock) };
}

export const plain = (chars: readonly { text: string }[]): string => chars.map((c) => c.text).join('');
export const texts = (page: { infos: BlockInfo[] }): string[] => page.infos.map((info) => info.lines.map((line) => plain(info.chars.slice(line.from, line.to)).trimEnd()).join('|'));

/** The block's text as it is, ready to be changed. */
export const original = (block: BlockInfo): BlockEdit => ({ chars: block.chars.map(({ text, style }, from) => ({ text, style, from })), styles: block.styles });

/** Replaces the first occurrence of `find`; the new letters have the style of the first replaced one. */
export function replace(edit: BlockEdit, find: string, text: string): BlockEdit {
  const at = plain(edit.chars).indexOf(find);
  if (at < 0) throw new Error(`"${find}" not found in "${plain(edit.chars)}"`);
  const { style } = edit.chars[Math.min(at, edit.chars.length - 1)]!;
  return { ...edit, chars: [...edit.chars.slice(0, at), ...[...text].map((c): EditedChar => ({ text: c, style })), ...edit.chars.slice(at + find.length)] };
}

/** Gives the first occurrence of `find` another look. */
export function restyle(edit: BlockEdit, find: string, look: Partial<StyleInfo>): BlockEdit {
  const at = plain(edit.chars).indexOf(find);
  if (at < 0) throw new Error(`"${find}" not found`);
  const base = edit.chars[at]!.style;
  const styles = [...edit.styles, { ...edit.styles[base]!, base: edit.styles[base]!.base ?? base, ...look }];
  return { ...edit, styles, chars: edit.chars.map((c, i) => (i >= at && i < at + find.length ? { ...c, style: styles.length - 1 } : c)) };
}

/** A one-page document with Helvetica as F1 and Helvetica-Bold as B. */
export const pageWith = (content: string, extra: Omit<Partial<RawPage>, 'resources'> & { resources?: (c: PDFContext) => Record<string, unknown> } = {}): Promise<PDFDocument> =>
  rawPdf((c) => [{ ...extra, content, resources: { Font: { F1: helvetica(c), B: helvetica(c, 'WinAnsiEncoding', 'Helvetica-Bold') }, ...extra.resources?.(c) } }]);

/** Applies changes to a page of a copy, saves it, and opens the result like any other file. */
export const change = (original: PDFDocument, changes: (page: OpenPage) => BlockChange[], index = 0): Promise<OpenPage & { bytes: Uint8Array }> =>
  apply(original, (page) => ({ blocks: changes(page) }), index);

/** The same for pictures; `ids` are those of the page in drawing order. */
export const changeImages = (
  original: PDFDocument,
  changes: (ids: string[]) => ImageChange[],
  pictures?: (doc: PDFDocument) => Map<string, PDFRef>,
): Promise<OpenPage & { bytes: Uint8Array }> => apply(original, (page) => ({ images: changes(page.content.images.map(imageId)) }), 0, pictures);

async function apply(original: PDFDocument, changes: (page: OpenPage) => PageChanges, index: number, pictures?: (doc: PDFDocument) => Map<string, PDFRef>): Promise<OpenPage & { bytes: Uint8Array }> {
  const doc = await PDFDocument.load(await original.save({ useObjectStreams: false }), { updateMetadata: false });
  const page = await openPage(doc, index);
  const bundled = new BundledFonts(loadFontFile);
  const { moves } = await changePage(doc, index, changes(page), new FontStore(loadCMap), bundled, pictures?.(doc));
  followContents(doc, index, new NoteReader(doc), moves);
  bundled.finish(doc);
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  return { ...(await openPage(await PDFDocument.load(bytes, { updateMetadata: false }), index)), bytes };
}

/** Changes the text of the block that contains `find`. */
export const retype = (doc: PDFDocument, find: string, text: string): ReturnType<typeof change> =>
  change(doc, ({ infos }) => {
    const info = infos.find((b) => plain(b.chars).includes(find))!;
    return [{ id: info.id, edit: replace(original(info), find, text) }];
  });
