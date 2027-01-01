/** A document that is open in the editor, with everything that works on it. */
import { PDFWorker, openPdfDocument, type PDFDocumentProxy } from '../../pdf/renderers/pdfjs';
import { WorkerConnection, runInWorker, type RunOptions } from '../../pdf/workers/client';
import type { EditorAsset } from '../../pdf/engines/annotations';
import { changesOf } from './edits';
import { Editor } from './editor';
import { LiveFonts } from './liveFonts';
import { OpenDocument, type Engines, type OpenedFile } from './openDocument';
import type { View } from './useStage';

export interface Session {
  document: OpenDocument;
  editor: Editor;
  fonts: LiveFonts;
  /** What was in sight last, for coming back from the saved file. */
  view: View;
}

/** One worker that changes pages and one that draws them. Both stay open, so that every change is quick. */
export function startEngines(): Engines {
  const worker = new WorkerConnection();
  const renderer = new PDFWorker();
  return {
    worker,
    openPdf: (bytes) => openPdfDocument(bytes, undefined, undefined, renderer),
    close: () => {
      worker.close();
      renderer.destroy();
    },
  };
}

export async function openSession(file: OpenedFile, original: PDFDocumentProxy, engines: Engines): Promise<Session> {
  const document = await OpenDocument.open(file, original, engines);
  return { document, editor: new Editor(document), fonts: new LiveFonts(engines), view: { page: 0 } };
}

export function closeSession({ document, fonts }: Session): void {
  fonts.close();
  document.close();
}

/** Writes all changes into a new file. In a final copy, form fields and the notes of other apps become part of their pages. */
export async function saveSession({ document, editor }: Session, isFinal: boolean, options: RunOptions): Promise<Uint8Array> {
  const { objects, pages } = editor.state.edits;
  const changes = Object.fromEntries(Object.entries(pages).map(([page, edits]) => [page, changesOf(edits)]));
  const used = new Set([
    ...objects.flatMap((object) => (object.type === 'image' ? [object.assetId] : [])),
    ...Object.values(changes).flatMap(({ images }) => images.flatMap(({ replacement }) => replacement?.picture ?? [])),
  ]);
  const assets: Record<string, EditorAsset> = {};
  for (const id of used) {
    const { kind, bytes, width, height } = document.pictures.get(id)!;
    assets[id] = { kind, bytes: bytes.slice(), width, height };
  }
  const usedCodes = await document.engines.worker.run('editUsedCodes', undefined, options);
  return runInWorker('editorExport', { source: await document.source(), edits: { objects: [...objects], assets, pages: changes, usedCodes, isFinal } }, options);
}
