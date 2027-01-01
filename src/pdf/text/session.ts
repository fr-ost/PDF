/**
 * An open document in the worker while someone edits it: describes its pages
 * and shows how a page looks with changes. The document itself is never
 * changed; every preview starts from the original page.
 */
import { PDFDocument, PDFName, PDFObjectCopier, type PDFRef } from '@cantoo/pdf-lib';
import { assembleNewFromDocs } from '../engines/assemble';
import { embedImage } from '../engines/embedImage';
import { getPageGeometry } from '../engines/geometry';
import { loadPdf, type PdfSource } from '../engines/load';
import { readDocumentForm } from '../engines/overlays';
import { FormReader } from '../forms/fields';
import { showAnswers } from '../forms/fill';
import type { DocumentForm } from '../forms/model';
import { changeNotes, putStandIns } from '../notes/change';
import { followContents } from '../notes/follow';
import type { NoteInfo } from '../notes/model';
import { NoteReader, type Note } from '../notes/read';
import { changeTextBoxes, readTexts, type TextBox } from '../notes/textBoxes';
import { BUNDLED_FACES, fontChain, bundledFace } from './bundled';
import { BundledFonts } from './bundledFonts';
import type { CMapLoader } from './cmap';
import { FontStore, type PageContent } from './content';
import { describeBlock, describeImages } from './describe';
import { describeFace, describeFont } from './fontInfo';
import { layoutText } from './layout';
import type { FontInfo, PageChanges, PageText, PictureFile } from './model';
import type { PdfFont } from './pdfFont';
import { changePage } from './rewrite';
import { stringOperand } from './units';

/** Files that come with the extension. */
export interface EngineFiles {
  loadCMap: CMapLoader;
  loadFontFile: (file: string) => Promise<Uint8Array>;
}

/** A line of a font sheet: a font, and what each of its glyphs on that line stands for. */
export interface SheetRow {
  font: string;
  texts: string[];
}

/** How a page looks with changes. */
export interface PagePreview {
  /** A document with just that page. */
  bytes: Uint8Array;
  /** What lies above it now. */
  notes: NoteInfo[];
}

/** Most glyphs that a font sheet shows of one font. Others are drawn by what they stand for. */
const SHEET_GLYPHS = 4000;

export class EditSession {
  /** Size of every page as it is shown. */
  readonly pages: { width: number; height: number }[];
  private readonly fonts: FontStore;
  private readonly formReader: FormReader;
  private readonly noteReader: NoteReader;
  /** Reads the bundled fonts to measure them. Every preview embeds its own. */
  private readonly faceStore: BundledFonts;
  private readonly fontFiles = new Map<string, Promise<Uint8Array>>();
  private readonly described = new Set<string>();
  private readonly pictures = new Map<string, PDFRef>();
  private last: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly doc: PDFDocument,
    files: EngineFiles,
  ) {
    this.fonts = new FontStore(files.loadCMap);
    this.formReader = new FormReader(doc, this.fonts);
    this.noteReader = new NoteReader(doc);
    this.loadFontFile = (file) => {
      let data = this.fontFiles.get(file);
      if (!data) this.fontFiles.set(file, (data = files.loadFontFile(file)));
      return data;
    };
    this.faceStore = new BundledFonts(this.loadFontFile);
    this.pages = doc.getPages().map((page) => {
      const { width, height } = getPageGeometry(page);
      return { width, height };
    });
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
      const { content, boxes, typefaces } = await readTexts(this.doc, index, this.noteReader, this.fonts);
      const fields = await this.formReader.page(index);
      const newFonts: FontInfo[] = [];
      const formFonts = await Promise.all(fields.flatMap(({ look }) => (look.own ? [this.fonts.find(look.own, this.doc)] : [])));
      for (const font of new Set([...[content, ...boxes.map((own) => own.content)].flatMap(fontsOf), ...formFonts.filter((font) => font !== undefined)])) {
        font.settle();
        if (this.described.has(font.key)) continue;
        this.described.add(font.key);
        newFonts.push(describeFont(font));
      }
      newFonts.push(...(await this.describeFaces([...typefaces.flatMap((face) => fontChain(face, []).filter(bundledFace)), ...fields.map(({ look }) => look.font)])));
      return {
        box,
        blocks: [...layoutText(content, box), ...boxes.map(({ block }) => block)].map(describeBlock),
        images: describeImages(content),
        fields,
        notes: infosOf(this.noteReader.page(index), boxes),
        fonts: typefaces.map(({ id }) => id),
        newFonts,
        isScan: isScan(content, box),
      };
    });
  }

  /** What is to know about the form and the notes of the whole document. */
  form(): Promise<DocumentForm> {
    return this.queue(() => Promise.resolve(readDocumentForm(this.doc, this.formReader)));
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

  /**
   * A page that shows the document's fonts, line by line, with every letter
   * they have. A browser that opens it has the fonts, and tells what it calls
   * them and their letters.
   */
  fontSheet(ids: readonly string[]): Promise<{ bytes: Uint8Array; rows: SheetRow[] }> {
    return this.queue(async () => {
      const sheet = await PDFDocument.create({ updateMetadata: false });
      const copier = PDFObjectCopier.for(this.doc.context, sheet.context);
      const rows: SheetRow[] = [];
      const lines: string[] = [];
      const page = sheet.addPage([100, 100]);
      for (const id of ids) {
        const font = await this.fonts.find(id, this.doc);
        if (!font || font.kind === 'type3' || font.vertical) continue;
        const glyphs = [...font.writableTexts(SHEET_GLYPHS).keys()].flatMap((text) => {
          const own = font.encode(text);
          return own?.length === 1 ? own : [];
        });
        if (!glyphs.length) continue;
        const name = page.node.newFontDictionary('F', copier.copy(font.ref ?? font.dict) as PDFRef);
        lines.push(`BT ${String(name)} 1 Tf 0 10 Td ${stringOperand(glyphs, font.kind !== 'composite')} Tj ET`);
        rows.push({ font: id, texts: glyphs.map(({ text }) => text) });
      }
      page.node.set(PDFName.of('Contents'), sheet.context.register(sheet.context.flateStream(lines.join('\n'))));
      return { bytes: await sheet.save({ useObjectStreams: false }), rows };
    });
  }

  /** The page with changes. Each picture is needed once, for the first preview that shows it. */
  preview(index: number, changes: PageChanges, pictures: Readonly<Record<string, PictureFile>> = {}): Promise<PagePreview> {
    return this.queue(async () => {
      const { doc } = this;
      const { context } = doc;
      // They stay in the document, because encoding them again for every preview takes too long.
      for (const [id, file] of Object.entries(pictures)) this.pictures.set(id, await embedPicture(doc, file));
      const { node } = doc.getPage(index);
      const entries = new Map(node.entries());
      const last = context.largestObjectNumber;
      const putBack = putStandIns(doc, index);
      try {
        const bundled = new BundledFonts(this.loadFontFile);
        // Fields without a name are known by their place among the links and notes, which other changes alter.
        await showAnswers(doc, index, changes.fields ?? {}, this.formReader, bundled);
        changeNotes(doc, index, this.noteReader, changes.notes ?? []);
        const texts = await readTexts(doc, index, this.noteReader, this.fonts);
        await changeTextBoxes(doc, index, texts, changes.blocks ?? [], this.fonts, bundled);
        const { moves } = await changePage(doc, index, changes, this.fonts, bundled, this.pictures, texts);
        const { copies } = followContents(doc, index, this.noteReader, moves, changes.notes);
        bundled.finish(doc);
        const page = await assembleNewFromDocs(new Map([[0, doc]]), [{ source: 0, page: index }], { isPreview: true });
        const bytes = await page.save({ useObjectStreams: false, addDefaultPage: false, updateFieldAppearances: false });
        return { bytes, notes: infosOf(this.noteReader.page(index, copies), texts.boxes) };
      } finally {
        for (const key of node.keys()) if (!entries.has(key)) node.delete(key);
        for (const [key, value] of entries) node.set(key, value);
        putBack();
        for (const [ref] of context.enumerateIndirectObjects().reverse()) {
          if (ref.objectNumber <= last) break;
          context.delete(ref);
        }
        context.largestObjectNumber = last;
      }
    });
  }

  /** The codes the described fonts are known to draw, see FontStore. */
  usedCodes(): Promise<Record<string, number[]>> {
    return this.queue(() => this.fonts.usedCodes());
  }
}

export async function embedPicture(doc: PDFDocument, { kind, bytes }: PictureFile): Promise<PDFRef> {
  const image = await embedImage(doc, kind, bytes);
  await image.embed();
  return image.ref;
}

const fontsOf = (content: PageContent): PdfFont[] => [...new Set(content.shows.flatMap(({ state }) => state.font?.font ?? []))];

/** What the editor is told about notes. Those with a text that can be changed know where it is. */
function infosOf(notes: readonly Note[], boxes: readonly TextBox[]): NoteInfo[] {
  const blocks = new Map(boxes.map(({ note, block }) => [note.info.id, block.id]));
  return notes.map(({ info }) => {
    const block = blocks.get(info.id);
    return block === undefined ? info : { ...info, block };
  });
}

/** Scanners put one picture on a page, and text recognition adds invisible letters to it. */
function isScan(content: PageContent, box: PageText['box']): boolean {
  const area = (b: PageText['box']): number => (b[2] - b[0]) * (b[3] - b[1]);
  const letters = content.shows.filter((show) => !show.hidden).reduce((sum, show) => sum + show.glyphs.length, 0);
  return letters < 10 && describeImages(content).some((image) => area(image.box) > 0.6 * area(box));
}
