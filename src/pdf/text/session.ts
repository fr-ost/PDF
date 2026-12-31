/**
 * An open document in the worker while someone edits it: describes its pages
 * and shows how a page looks with changes. The document itself is never
 * changed; every preview starts from the original page.
 */
import type { PDFDocument, PDFRef } from '@cantoo/pdf-lib';
import { assembleNewFromDocs } from '../engines/assemble';
import { getPageGeometry } from '../engines/geometry';
import { loadPdf, type PdfSource } from '../engines/load';
import { BUNDLED_FACES, fontChain, bundledFace } from './bundled';
import { BundledFonts } from './bundledFonts';
import type { CMapLoader } from './cmap';
import { FontStore, readPageContent, type PageContent } from './content';
import { describeBlock, describeImages } from './describe';
import { describeFace, describeFont } from './fontInfo';
import { layoutText } from './layout';
import type { FontInfo, PageChanges, PageText, PictureFile } from './model';
import type { PdfFont } from './pdfFont';
import { changePage, pageTypefaces } from './rewrite';

/** Files that come with the extension. */
export interface EngineFiles {
  loadCMap: CMapLoader;
  loadFontFile: (file: string) => Promise<Uint8Array>;
}

export class EditSession {
  private readonly fonts: FontStore;
  /** Reads the bundled fonts to measure them. Every preview embeds its own. */
  private readonly faceStore: BundledFonts;
  private readonly fontFiles = new Map<string, Promise<Uint8Array>>();
  private readonly described = new Set<string>();
  private readonly pictures = new Map<string, Promise<PDFRef>>();
  private last: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly doc: PDFDocument,
    files: EngineFiles,
  ) {
    this.fonts = new FontStore(files.loadCMap);
    this.loadFontFile = (file) => {
      let data = this.fontFiles.get(file);
      if (!data) this.fontFiles.set(file, (data = files.loadFontFile(file)));
      return data;
    };
    this.faceStore = new BundledFonts(this.loadFontFile);
  }

  private readonly loadFontFile: EngineFiles['loadFontFile'];

  static async open(source: PdfSource, files: EngineFiles): Promise<EditSession> {
    return new EditSession((await loadPdf(source)).doc, files);
  }

  /** The document is taken apart and put together again for every answer, so there is only one at a time. */
  private queue<T>(job: () => Promise<T>): Promise<T> {
    const result = this.last.then(job);
    this.last = result.catch(() => undefined);
    return result;
  }

  get objectCount(): number {
    return this.doc.context.enumerateIndirectObjects().length;
  }

  page(index: number): Promise<PageText> {
    return this.queue(async () => {
      const { box } = getPageGeometry(this.doc.getPage(index));
      const content = await readPageContent(this.doc, index, this.fonts);
      const typefaces = pageTypefaces(content);
      const newFonts: FontInfo[] = [];
      for (const font of fontsOf(content)) {
        font.settle();
        if (this.described.has(font.key)) continue;
        this.described.add(font.key);
        newFonts.push(describeFont(font));
      }
      newFonts.push(...(await this.describeFaces(typefaces.flatMap((face) => fontChain(face, []).filter(bundledFace)))));
      return {
        box,
        blocks: layoutText(content, box).map(describeBlock),
        images: describeImages(content),
        fonts: typefaces.map(({ id }) => id),
        newFonts,
        isScan: isScan(content, box),
      };
    });
  }

  /** The bundled fonts that were not described yet. */
  faces(): Promise<FontInfo[]> {
    return this.queue(() => this.describeFaces(BUNDLED_FACES.map(({ id }) => id)));
  }

  private async describeFaces(ids: readonly string[]): Promise<FontInfo[]> {
    const fresh = [...new Set(ids)].filter((id) => !this.described.has(id));
    for (const id of fresh) this.described.add(id);
    const faces = await Promise.all(fresh.map((id) => this.faceStore.get(id)));
    return faces.flatMap((face) => (face ? [describeFace(face)] : []));
  }

  /** The page with changes, as a document of one page. */
  preview(index: number, changes: PageChanges, pictures: Readonly<Record<string, PictureFile>> = {}): Promise<Uint8Array> {
    return this.queue(async () => {
      const { doc } = this;
      const { context } = doc;
      const refs = await this.embed(pictures);
      const { node } = doc.getPage(index);
      const entries = new Map(node.entries());
      const last = context.largestObjectNumber;
      try {
        const bundled = new BundledFonts(this.loadFontFile);
        await changePage(doc, index, changes, this.fonts, bundled, refs);
        bundled.finish(doc);
        const page = await assembleNewFromDocs(new Map([[0, doc]]), [{ source: 0, page: index }]);
        return await page.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
      } finally {
        for (const key of node.keys()) if (!entries.has(key)) node.delete(key);
        for (const [key, value] of entries) node.set(key, value);
        for (const [ref] of context.enumerateIndirectObjects().reverse()) {
          if (ref.objectNumber <= last) break;
          context.delete(ref);
        }
        context.largestObjectNumber = last;
      }
    });
  }

  /** New pictures stay in the document, because encoding them again for every preview takes too long. */
  private async embed(pictures: Readonly<Record<string, PictureFile>>): Promise<Map<string, PDFRef>> {
    const refs = new Map<string, PDFRef>();
    for (const [id, file] of Object.entries(pictures)) {
      let ref = this.pictures.get(id);
      if (!ref) this.pictures.set(id, (ref = embedPicture(this.doc, file)));
      refs.set(id, await ref);
    }
    return refs;
  }

  /** The codes the described fonts are known to draw, see FontStore. */
  usedCodes(): Promise<Record<string, number[]>> {
    return this.queue(() => this.fonts.usedCodes());
  }
}

export async function embedPicture(doc: PDFDocument, { kind, bytes }: PictureFile): Promise<PDFRef> {
  const image = kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  await image.embed();
  return image.ref;
}

const fontsOf = (content: PageContent): Set<PdfFont> => new Set(content.shows.flatMap(({ state }) => state.font?.font ?? []));

/** Scanners put one picture on a page, and text recognition adds invisible letters to it. */
function isScan(content: PageContent, box: PageText['box']): boolean {
  const area = (b: PageText['box']): number => (b[2] - b[0]) * (b[3] - b[1]);
  const letters = content.shows.filter((show) => !show.hidden).reduce((sum, show) => sum + show.glyphs.length, 0);
  return letters < 10 && describeImages(content).some((image) => area(image.box) > 0.6 * area(box));
}
