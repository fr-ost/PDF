/** Opens documents for the editor without a browser: the engine runs right here instead of in a worker. */
import { OpenDocument, type Engines } from '@/features/editor/openDocument';
import type { PDFDocumentProxy } from '@/pdf/renderers/pdfjs';
import { EditSession } from '@/pdf/text/session';
import type { WorkerArgs, WorkerMethodName } from '@/pdf/workers/methods';
import { openWithPdfjs } from './pdfjs';
import { loadCMap, loadFontFile } from './textEngine';

export interface Call {
  method: WorkerMethodName;
  args: unknown;
}

/** What the worker does for the editor. `calls` lists what it was asked. */
export function inProcess(fail?: (call: Call) => boolean): Engines & { calls: Call[]; isClosed: () => boolean } {
  const calls: Call[] = [];
  let session: EditSession | undefined;
  let isClosed = false;
  const methods = {
    editOpen: async ({ source }: WorkerArgs<'editOpen'>) => (session = await EditSession.open(source, { loadCMap, loadFontFile })).pages,
    editFaces: () => session!.faces(),
    editCalculations: () => session!.calculations(),
    editPage: ({ page }: WorkerArgs<'editPage'>) => session!.page(page),
    editPreview: ({ page, changes, pictures }: WorkerArgs<'editPreview'>) => session!.preview(page, changes, pictures),
    editFontSheet: ({ fonts }: WorkerArgs<'editFontSheet'>) => session!.fontSheet(fonts),
    editUsedCodes: () => session!.usedCodes(),
  };
  const run = async (method: WorkerMethodName, args: unknown): Promise<unknown> => {
    calls.push({ method, args });
    if (fail?.({ method, args })) throw new Error('The worker failed.');
    return (methods as unknown as Record<string, (args: unknown) => unknown>)[method]!(args);
  };
  return {
    calls,
    isClosed: () => isClosed,
    worker: { run: run as Engines['worker']['run'] },
    close: () => void (isClosed = true),
    openPdf: async (bytes) => (await openWithPdfjs(bytes)) as unknown as PDFDocumentProxy,
  };
}

export async function openForEditing(bytes: Uint8Array, engines: Engines = inProcess()): Promise<OpenDocument> {
  return OpenDocument.open({ name: 'test.pdf' }, (await openWithPdfjs(bytes)) as unknown as PDFDocumentProxy, engines);
}
