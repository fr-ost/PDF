/**
 * Fonts for drawing text while it is typed. PDF.js gives the browser every font
 * of a document that it opens, under names of its own and sometimes with other
 * characters for the letters. So the worker makes a document that shows all
 * letters of the fonts in a known order, and PDF.js tells what it made of them.
 */
import { OPS } from '../../pdf/renderers/operators';
import type { PDFDocumentProxy, PDFPageProxy } from '../../pdf/renderers/pdfjs';
import { bundledFace } from '../../pdf/text/bundled';
import type { SheetRow } from '../../pdf/text/session';
import type { Engines } from './openDocument';

export interface LiveFont {
  /** For the canvas, in a size in pixels. */
  css: (px: number) => string;
  /** The characters that show a text, where these are not the text itself. */
  glyphs: ReadonlyMap<string, string>;
  /** Replaces a font that is not in the file, so its letters may have other widths. */
  isStandIn: boolean;
}

/** What PDF.js knows about a font. */
interface FontObject {
  loadedName: string;
  fallbackName: string;
  black?: boolean;
  bold?: boolean;
  italic?: boolean;
  remeasure?: boolean;
  systemFontInfo?: { css: string } | null;
}

const NO_GLYPHS: ReadonlyMap<string, string> = new Map();

/** Name that a font of the extension has in the browser. */
export const bundledFamily = (id: string): string => `Unique PDF ${id}`;

/** Makes a font of the extension known to the browser. Returns the name of its family. */
export async function loadBundledFace(id: string): Promise<string> {
  const family = bundledFamily(id);
  const face = new FontFace(family, `url("/fonts/${bundledFace(id)!.file}")`);
  document.fonts.add(await face.load());
  return family;
}

export class LiveFonts {
  private readonly fonts = new Map<string, LiveFont>();
  private readonly loading = new Map<string, Promise<void>>();
  /** The browser has their fonts as long as they are open. */
  private readonly sheets: PDFDocumentProxy[] = [];
  private isClosed = false;

  constructor(
    private readonly engines: Engines,
    private readonly loadFace: (id: string) => Promise<string> = loadBundledFace,
  ) {}

  /** Undefined while the font is not there, and if the browser cannot draw it. */
  get(id: string): LiveFont | undefined {
    return this.fonts.get(id);
  }

  /** Gets fonts ready. What did not work is tried again the next time. */
  async load(ids: Iterable<string>): Promise<void> {
    const wanted = [...new Set(ids)];
    const fresh = wanted.filter((id) => !this.loading.has(id));
    const own = fresh.filter((id) => !bundledFace(id));
    const start = (some: readonly string[], job: Promise<void>): void => {
      const done = job.catch((error: unknown) => {
        console.warn('Some fonts are not available while typing.', error);
        for (const id of some) this.loading.delete(id);
      });
      for (const id of some) this.loading.set(id, done);
    };
    for (const id of fresh) if (bundledFace(id)) start([id], this.loadBundled(id));
    if (own.length) start(own, this.loadSheet(own));
    await Promise.all(wanted.map((id) => this.loading.get(id)));
  }

  private async loadBundled(id: string): Promise<void> {
    const family = await this.loadFace(id);
    this.fonts.set(id, { css: (px) => `${px}px "${family}"`, glyphs: NO_GLYPHS, isStandIn: false });
  }

  private async loadSheet(ids: string[]): Promise<void> {
    const { bytes, rows } = await this.engines.worker.run('editFontSheet', { fonts: ids });
    if (!rows.length) return;
    const sheet = await this.engines.openPdf(bytes);
    if (this.isClosed) void sheet.loadingTask.destroy();
    else {
      this.sheets.push(sheet);
      await this.readSheet(await sheet.getPage(1), rows);
    }
  }

  private async readSheet(page: PDFPageProxy, rows: readonly SheetRow[]): Promise<void> {
    const { fnArray, argsArray } = await page.getOperatorList();
    let name = '';
    let row = 0;
    for (let i = 0; i < fnArray.length; i++) {
      const args = argsArray[i] as unknown[];
      if (fnArray[i] === OPS.setFont) name = args[0] as string;
      if (fnArray[i] !== OPS.showText) continue;
      const { font, texts } = rows[row++]!;
      const characters = (args[0] as ({ fontChar?: string } | number)[]).flatMap((glyph) => (typeof glyph === 'object' ? (glyph.fontChar ?? '') : []));
      // PDF.js reads the codes in another way, so nothing is known about its letters.
      if (characters.length !== texts.length) continue;
      const object = await new Promise<FontObject>((resolve) => page.commonObjs.get(name, resolve));
      this.fonts.set(font, describe(object, new Map(texts.map((text, k) => [text, characters[k]!]))));
    }
  }

  close(): void {
    this.isClosed = true;
    for (const sheet of this.sheets) void sheet.loadingTask.destroy();
  }
}

/** The same choices as in PDF.js when it draws a page. */
function describe({ loadedName, fallbackName, black, bold, italic, remeasure, systemFontInfo }: FontObject, glyphs: ReadonlyMap<string, string>): LiveFont {
  const typeface = systemFontInfo?.css || `"${loadedName}", ${fallbackName}`;
  const [slope, weight] = [italic ? 'italic' : 'normal', black ? '900' : bold ? 'bold' : 'normal'];
  return { css: (px) => `${slope} ${weight} ${px}px ${typeface}`, glyphs, isStandIn: !!remeasure };
}
