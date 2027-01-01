/**
 * The document that is open in the editor. The worker reads its pages and
 * applies changes to them, PDF.js draws the result; this keeps what both have
 * found out, and what they need to know only once.
 */
import type { EditorAsset } from '../../pdf/engines/annotations';
import type { PdfSource } from '../../pdf/engines/load';
import type { DocumentForm } from '../../pdf/forms/model';
import type { Matrix } from '../../pdf/matrix';
import type { NoteInfo } from '../../pdf/notes/model';
import type { PDFDocumentProxy, PDFPageProxy } from '../../pdf/renderers/pdfjs';
import { FontBook } from '../../pdf/text/metrics';
import type { PageChanges, PageText, PictureFile } from '../../pdf/text/model';
import type { PagePreview } from '../../pdf/text/session';
import type { WorkerConnection } from '../../pdf/workers/client';
import type { EditorDocument } from './editor';
import type { PageModel } from './shownText';

/** What is known about a file besides its content. */
export type OpenedFile = Omit<PdfSource, 'bytes'>;

/** What does the work for an open document. */
export interface Engines {
  worker: Pick<WorkerConnection, 'run'>;
  /** Opens a file that the worker has made. */
  openPdf: (bytes: Uint8Array) => Promise<PDFDocumentProxy>;
  close: () => void;
}

/** A picture that was added or that replaces one of the document. */
export interface AddedPicture extends EditorAsset {
  /** For showing it on the page. */
  url: string;
}

/** A page as it will be in the saved file, but without what was added to it. */
export interface ExactPage {
  page: PDFPageProxy;
  /** The notes, markings and links of the document that lie above it. */
  notes: readonly NoteInfo[];
  close: () => void;
}

const isUnchanged = ({ blocks = [], images = [], fields = {}, notes = [] }: PageChanges): boolean => blocks.length + images.length + notes.length + Object.keys(fields).length === 0;

export class OpenDocument implements EditorDocument {
  readonly book = new FontBook();
  readonly pictures = new Map<string, AddedPicture>();
  private readonly models = new Map<number, PageModel>();
  private readonly reading = new Map<number, Promise<PageModel>>();
  private readonly sentPictures = new Set<string>();
  private readonly listeners = new Set<() => void>();
  form: DocumentForm = { calculations: [], signatures: [], hasFields: false, hasNotes: false };
  /** Counts up whenever more is known. */
  version = 0;

  private constructor(
    readonly engines: Engines,
    private readonly file: OpenedFile,
    private readonly original: PDFDocumentProxy,
    /** Size of every page as it is shown, in points. */
    readonly sizes: readonly { width: number; height: number }[],
  ) {}

  /** `original` is the file in PDF.js. It stays open when this document is closed. */
  static async open(file: OpenedFile, original: PDFDocumentProxy, engines: Engines): Promise<OpenDocument> {
    try {
      const source = { ...file, bytes: await original.getData() };
      const document = new OpenDocument(engines, file, original, await engines.worker.run('editOpen', { source }));
      document.book.add(await engines.worker.run('editFaces', undefined));
      document.form = await engines.worker.run('editForm', undefined);
      return document;
    } catch (error) {
      engines.close();
      throw error;
    }
  }

  close(): void {
    this.engines.close();
    for (const { url } of this.pictures.values()) URL.revokeObjectURL(url);
  }

  /** The file that was opened. On disk it may have been changed, moved or deleted since. */
  async source(): Promise<PdfSource> {
    return { ...this.file, bytes: await this.original.getData() };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  get pageCount(): number {
    return this.sizes.length;
  }

  page(index: number): PageModel | undefined {
    return this.models.get(index);
  }

  /** Reads what is on a page, once. */
  read(index: number): Promise<PageModel> {
    let reading = this.reading.get(index);
    if (!reading) this.reading.set(index, (reading = this.readPage(index)));
    return reading;
  }

  private async readPage(index: number): Promise<PageModel> {
    const [page, text] = await Promise.all([
      this.original.getPage(index + 1),
      this.engines.worker.run('editPage', { page: index }).catch((error: unknown) => {
        console.warn(`Page ${index + 1} cannot be read.`, error);
        return undefined;
      }),
    ]);
    // Everything here is in points, also on pages that are measured in larger units.
    const { width, height, transform } = page.getViewport({ scale: 1 / page.userUnit });
    const none: PageText = { box: page.view as PageText['box'], blocks: [], images: [], fields: [], notes: [], fonts: [], newFonts: [], isScan: false };
    const { newFonts, fonts } = text ?? none;
    this.book.add(newFonts);
    const model: PageModel = { index, width, height, toView: transform as Matrix, text: text ?? none, fonts: this.book.page(fonts), ...(!text && { isUnreadable: true }) };
    this.models.set(index, model);
    this.version++;
    for (const listener of [...this.listeners]) listener();
    return model;
  }

  addPicture(id: string, picture: AddedPicture): void {
    this.pictures.set(id, picture);
  }

  /** The page with changes. Close it when it is not needed any more. */
  async exact(index: number, changes: PageChanges): Promise<ExactPage> {
    if (isUnchanged(changes)) return { page: await this.original.getPage(index + 1), notes: this.models.get(index)?.text.notes ?? [], close: () => undefined };
    const pictures = this.unsentPictures(changes);
    const ids = Object.keys(pictures);
    for (const id of ids) this.sentPictures.add(id);
    let preview: PagePreview;
    try {
      preview = await this.engines.worker.run('editPreview', { page: index, changes, ...(ids.length > 0 && { pictures }) });
    } catch (error) {
      for (const id of ids) this.sentPictures.delete(id);
      throw error;
    }
    const proxy = await this.engines.openPdf(preview.bytes);
    return { page: await proxy.getPage(1), notes: preview.notes, close: () => void proxy.loadingTask.destroy() };
  }

  private unsentPictures({ images = [] }: PageChanges): Record<string, PictureFile> {
    const pictures: Record<string, PictureFile> = {};
    for (const { replacement } of images) {
      const file = replacement && this.pictures.get(replacement.picture);
      // The worker takes over what it gets, and saving needs the picture as well.
      if (file && !this.sentPictures.has(replacement.picture)) pictures[replacement.picture] = { kind: file.kind, bytes: file.bytes.slice() };
    }
    return pictures;
  }
}
