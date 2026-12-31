/** Typed RPC client for the processing worker. */
import { PdfToolError, deserializeError, type SerializedError } from '../errors';
import type { WorkerArgs, WorkerMethodName, WorkerResult } from './methods';
import { collectTransferables } from './transfer';

export interface RunOptions {
  signal?: AbortSignal;
  onProgress?: (value: number, label?: string) => void;
}

type WorkerMessage =
  | { id: number; type: 'progress'; value: number; label?: string }
  | { id: number; type: 'result'; result: unknown }
  | { id: number; type: 'error'; error: SerializedError };

interface Job {
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
  onProgress: RunOptions['onProgress'];
}

const cancelled = (): PdfToolError => new PdfToolError('CANCELLED', 'Processing was cancelled.');

/** A worker that stays open and answers any number of questions, also several at a time. */
export class WorkerConnection {
  private readonly worker = new Worker(new URL('./processing.worker.ts', import.meta.url), { type: 'module', name: 'unique-pdf-processing' });
  private readonly jobs = new Map<number, Job>();
  private nextId = 1;
  /** Why the worker no longer answers. */
  private end: PdfToolError | undefined;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      const job = this.jobs.get(data.id);
      if (data.type === 'progress') {
        job?.onProgress?.(data.value, data.label);
        return;
      }
      this.jobs.delete(data.id);
      if (data.type === 'result') job?.resolve(data.result);
      else job?.reject(deserializeError(data.error));
    };
    this.worker.onerror = (event) => {
      event.preventDefault();
      const text = event.message || '';
      this.stop(/memory|allocation/i.test(text) ? new PdfToolError('OUT_OF_MEMORY', 'The browser ran out of memory.') : new PdfToolError('UNKNOWN', text || 'The processing worker stopped unexpectedly.'));
    };
    this.worker.onmessageerror = () => this.stop(new PdfToolError('UNKNOWN', 'Could not transfer data from the processing worker.'));
  }

  /** Buffers in the arguments move to the worker, so pass copies of what is needed again. */
  run<M extends WorkerMethodName>(method: M, args: WorkerArgs<M>, { signal, onProgress }: RunOptions = {}): Promise<WorkerResult<M>> {
    return new Promise<WorkerResult<M>>((resolve, reject) => {
      const end = signal?.aborted ? cancelled() : this.end;
      if (end) {
        reject(end);
        return;
      }
      const id = this.nextId++;
      const onAbort = (): void => {
        this.jobs.delete(id);
        reject(cancelled());
      };
      const settled = (): void => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.jobs.set(id, {
        resolve: (result) => {
          settled();
          resolve(result as WorkerResult<M>);
        },
        reject: (error) => {
          settled();
          reject(error);
        },
        onProgress,
      });
      this.worker.postMessage({ id, method, args }, [...collectTransferables(args)]);
    });
  }

  close(): void {
    this.stop(cancelled());
  }

  private stop(reason: PdfToolError): void {
    if (this.end) return;
    this.end = reason;
    this.worker.terminate();
    for (const { reject } of this.jobs.values()) reject(reason);
    this.jobs.clear();
  }
}

/** One job with a worker of its own. Cancelling it ends the worker at once. */
export async function runInWorker<M extends WorkerMethodName>(method: M, args: WorkerArgs<M>, options: RunOptions = {}): Promise<WorkerResult<M>> {
  if (options.signal?.aborted) throw cancelled();
  const connection = new WorkerConnection();
  try {
    return await connection.run(method, args, options);
  } finally {
    connection.close();
  }
}
