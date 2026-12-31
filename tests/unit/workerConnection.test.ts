/** Talking to the processing worker: single jobs, and a worker that stays open while a document is edited. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkerConnection, runInWorker } from '@/pdf/workers/client';

type Message = { id: number; method: string; args: unknown };

/** Stands in for the browser's Worker and lets the test answer. */
class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  sent: Message[] = [];
  closed = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(message: Message): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.closed = true;
  }
  answer(index: number, result: unknown): void {
    this.onmessage?.({ data: { id: this.sent[index]!.id, type: 'result', result } });
  }
}

beforeEach(() => {
  FakeWorker.all = [];
  vi.stubGlobal('Worker', FakeWorker);
});
afterEach(() => vi.unstubAllGlobals());

const source = { source: { bytes: new Uint8Array(1), name: 'a.pdf' } };

describe('a single job', () => {
  it('has a worker of its own, which ends with it', async () => {
    const job = runInWorker('securityInfo', source);
    const [worker] = FakeWorker.all;
    worker!.answer(0, { encrypted: false });
    expect(await job).toEqual({ encrypted: false });
    expect(worker!.closed).toBe(true);
  });

  it('ends at once when it is cancelled', async () => {
    const controller = new AbortController();
    const job = runInWorker('securityInfo', source, { signal: controller.signal });
    controller.abort();
    await expect(job).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(FakeWorker.all[0]!.closed).toBe(true);
  });

  it('is not started when it was cancelled before', async () => {
    await expect(runInWorker('securityInfo', source, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(FakeWorker.all.every((worker) => worker.sent.length === 0)).toBe(true);
  });

  it('reports progress and errors', async () => {
    const seen: number[] = [];
    const job = runInWorker('securityInfo', source, { onProgress: (value) => seen.push(value) });
    const [worker] = FakeWorker.all;
    const { id } = worker!.sent[0]!;
    worker!.onmessage?.({ data: { id, type: 'progress', value: 0.5 } });
    worker!.onmessage?.({ data: { id, type: 'error', error: { code: 'CORRUPT', message: 'broken' } } });
    await expect(job).rejects.toMatchObject({ code: 'CORRUPT' });
    expect(seen).toEqual([0.5]);
  });
});

describe('a worker that stays open', () => {
  it('answers several questions, in any order', async () => {
    const connection = new WorkerConnection();
    const [first, second] = [connection.run('securityInfo', source), connection.run('readMetadata', source)];
    const [worker] = FakeWorker.all;
    expect(FakeWorker.all).toHaveLength(1);
    worker!.answer(1, 'second');
    worker!.answer(0, 'first');
    expect(await Promise.all([first, second])).toEqual(['first', 'second']);
    expect(worker!.closed).toBe(false);
  });

  it('goes on when one question is no longer wanted', async () => {
    const connection = new WorkerConnection();
    const controller = new AbortController();
    const [first, second] = [connection.run('securityInfo', source, { signal: controller.signal }), connection.run('readMetadata', source)];
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: 'CANCELLED' });
    FakeWorker.all[0]!.answer(1, 'second');
    expect(await second).toBe('second');
  });

  it('fails everything that is open when it crashes, and whatever comes later', async () => {
    const connection = new WorkerConnection();
    const jobs = [connection.run('securityInfo', source), connection.run('readMetadata', source)];
    const outcome = Promise.all(jobs.map((job) => job.catch((error: { code: string }) => error.code)));
    FakeWorker.all[0]!.onerror?.({ message: 'Out of memory: allocation failed', preventDefault: () => undefined });
    expect(await outcome).toEqual(['OUT_OF_MEMORY', 'OUT_OF_MEMORY']);
    await expect(connection.run('securityInfo', source)).rejects.toMatchObject({ code: 'OUT_OF_MEMORY' });
  });

  it('cancels what is open when it is closed', async () => {
    const connection = new WorkerConnection();
    const job = connection.run('securityInfo', source);
    const outcome = job.catch((error: { code: string }) => error.code);
    connection.close();
    expect(await outcome).toBe('CANCELLED');
    expect(FakeWorker.all[0]!.closed).toBe(true);
  });
});
