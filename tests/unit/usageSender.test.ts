/**
 * Sending usage stats, with a fake storage and network.
 * The tests named "guard" protect against losing or reviving numbers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Report = { ev: string; id: string; t?: Record<string, number>; q?: number };
let stored: Record<string, unknown>;
let sent: Report[];
let network: (report: Report) => Promise<{ ok: boolean }>;
const usage = () => stored.usageStats as { consent: string; id: string; counts: { t: Record<string, number>; q: number } };

beforeEach(() => {
  vi.resetModules();
  stored = {};
  sent = [];
  network = async () => ({ ok: true });
  const listeners: ((changes: Record<string, { newValue?: unknown }>, area: string) => void)[] = [];
  const tell = (key: string, newValue?: unknown) => listeners.forEach((fn) => fn({ [key]: { newValue } }, 'local'));
  vi.stubGlobal('chrome', {
    runtime: { id: 'test', setUninstallURL: async () => {} },
    storage: {
      local: {
        get: async (key: string) => (key in stored ? { [key]: structuredClone(stored[key]) } : {}),
        set: async (values: Record<string, unknown>) => { for (const [k, v] of Object.entries(values)) { stored[k] = structuredClone(v); tell(k, v); } },
        remove: async (keys: string | string[]) => { for (const k of [keys].flat()) { delete stored[k]; tell(k); } },
      },
      onChanged: { addListener: (fn: (typeof listeners)[number]) => listeners.push(fn), removeListener: () => {} },
    },
  });
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const report = JSON.parse(String(init.body)) as Report;
    sent.push(report);
    return network(report);
  });
});
afterEach(() => vi.unstubAllGlobals());

const start = async () => {
  const m = await import('../../src/services/telemetry/usageStats');
  await m.setUsageStatsConsent(true);
  await vi.waitFor(() => expect(sent.length).toBe(1));
  await vi.waitFor(() => expect((stored.usageStats as { registered: boolean }).registered).toBe(true));
  await new Promise((r) => setTimeout(r, 20));
  sent = [];
  return m;
};
const LATER = () => Date.now() + 31 * 60_000;
const total = (key: 'q' | 'merge') => sent.reduce((n, r) => n + (key === 'q' ? (r.q ?? 0) : (r.t?.merge ?? 0)), 0);

describe('sending usage stats', () => {
  it('guard: a report that did not arrive is sent again with all its numbers', async () => {
    const m = await start();
    network = async () => { throw new TypeError('Failed to fetch'); };
    await m.noteAiQuestion();
    await m.noteToolUsed('merge');
    await new Promise((r) => setTimeout(r, 20)); // noteToolUsed looks for something to send, too
    await m.flushUsageStats(LATER());
    expect({ tries: sent.length, kept: usage().counts }).toMatchObject({ tries: 1, kept: { q: 1, t: { merge: 1 } } });
    sent = [];
    network = async () => ({ ok: true });
    await m.flushUsageStats(LATER());
    expect({ q: total('q'), merge: total('merge'), left: usage().counts }).toMatchObject({ q: 1, merge: 1, left: { q: 0, t: {} } });
  });

  it('guard: numbers added while a report is failing are kept, once', async () => {
    const m = await start();
    await m.noteAiQuestion();
    let fail = () => {};
    network = () => new Promise((_, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
    const sending = m.flushUsageStats(LATER());
    await vi.waitFor(() => expect(sent.length).toBe(1));
    const added = m.noteAiQuestion();
    await new Promise((r) => setTimeout(r, 10));
    fail();
    await Promise.all([sending, added]);
    expect(usage().counts.q).toBe(2);
  });

  it('guard: turning stats off while a report is failing does not bring the id or the numbers back', async () => {
    const m = await start();
    await m.noteAiQuestion();
    let fail = () => {};
    network = () => new Promise((_, reject) => (fail = () => reject(new TypeError('Failed to fetch'))));
    const sending = m.flushUsageStats(LATER());
    await vi.waitFor(() => expect(sent.length).toBe(1));
    const off = m.setUsageStatsConsent(false);
    await new Promise((r) => setTimeout(r, 10));
    fail();
    await Promise.all([sending, off]);
    expect(usage()).toMatchObject({ consent: 'off', id: '', counts: { q: 0, t: {} } });
    sent = [];
    await m.flushUsageStats(LATER());
    expect(sent).toEqual([]);
  });

  it('a page that closes before the answer arrives does not cause a second report with the same numbers', async () => {
    const m = await start();
    await m.noteAiQuestion();
    network = () => new Promise(() => {}); // the request arrives, but the popup is gone before the answer
    void m.flushUsageStats(LATER());
    await vi.waitFor(() => expect(sent.length).toBe(1));
    vi.resetModules(); // the next page starts afresh from storage
    const next = await import('../../src/services/telemetry/usageStats');
    network = async () => ({ ok: true });
    await next.flushUsageStats(LATER());
    expect(total('q')).toBe(1);
  });
});
