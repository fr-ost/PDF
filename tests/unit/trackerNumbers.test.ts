/**
 * Regression tests for the tracker Worker, against real SQLite standing in for D1.
 */
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module
import worker from '../../tracker/worker.js';
import { INITIAL_USAGE_STATE, nextEvent } from '../../src/services/telemetry/usageStats';

type Row = Record<string, unknown>;
const DAY = 86_400_000;

function d1(db: DatabaseSync) {
  const make = (sql: string, args: unknown[] = []) => ({
    sql, args,
    bind: (...a: unknown[]) => make(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) as Row[] }),
    first: async () => (db.prepare(sql).get(...(args as never[])) as Row | undefined) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return {
    prepare: (sql: string) => make(sql),
    batch: async (stmts: { sql: string; args: unknown[] }[]) => stmts.map((s) => ({ meta: { changes: Number(db.prepare(s.sql).run(...(s.args as never[])).changes) } })),
  };
}

let sqlite: DatabaseSync;
let env: { DB: ReturnType<typeof d1> };
let background: Promise<unknown>[] = [];
const call = async (path: string, init: RequestInit = {}) => {
  const res = (await worker.fetch(new Request(`https://tracker.example${path}`, init), env, { waitUntil: (p: Promise<unknown>) => background.push(p) })) as Response;
  await Promise.all(background);
  return res;
};
const send = (body: unknown) => call('/e', { method: 'POST', body: JSON.stringify(body) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON in assertions
const stats = async (days = 7) => (await (await call(`/api/stats?days=${days}`)).json()) as Record<string, any>;
const ID = 'a'.repeat(32);

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:');
  env = { DB: d1(sqlite) };
  background = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('tracker', () => {
  it('counts one install when the extension repeats an install report whose answer was lost', async () => {
    await send({ ev: 'install', id: ID, v: '1.3.0' });
    await send({ ev: 'install', id: ID, v: '1.3.0' }); // the same install tries again
    const s = await stats();
    expect(s.totals.installs).toBe(1);
    expect({ today: s.today.installs, range: s.range.installs, chart: s.series.at(-1).installs }).toEqual({ today: 1, range: 1, chart: 1 });
  });

  it('counts one update when the extension repeats an update report whose answer was lost', async () => {
    await send({ ev: 'install', id: ID, v: '1.2.0' });
    await send({ ev: 'update', id: ID, v: '1.3.0', pv: '1.2.0' });
    await send({ ev: 'update', id: ID, v: '1.3.0', pv: '1.2.0' });
    expect((await stats()).range.updates).toBe(1);
  });

  it('uses the same period for every number of a range', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // An uninstall on the day before the 7-day chart starts, but less than 7 × 24 hours ago.
    vi.setSystemTime(Date.UTC(2026, 11, 3, 20));
    await send({ ev: 'install', id: ID, v: '1.3.0', l: 'de', ai: 'available' });
    await call(`/u?id=${ID}&v=1.3.0`);
    vi.setSystemTime(Date.UTC(2026, 11, 10, 12));
    const s = await stats(7);
    expect(s.series[0].day).toBe('2026-12-04');
    const byVersion = (s.uninstallVersions as Row[]).reduce((n, r) => n + Number(r.n), 0);
    expect({ uninstallsByVersion: byVersion, installsByLanguage: s.languages.length }).toEqual({ uninstallsByVersion: s.range.uninstalls, installsByLanguage: s.platforms.length });
  });

  it('deletes per-day rows after 400 days, as the privacy policy says', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.UTC(2027, 11, 1);
    vi.setSystemTime(now - 401 * DAY);
    await send({ ev: 'install', id: ID, v: '1.3.0', t: { merge: 1 } });
    vi.setSystemTime(now);
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // 199 of 200 requests look like this
    for (let i = 0; i < 100; i++) await send({ ev: 'active', id: 'b'.repeat(32), v: '1.3.0' });
    const cutoff = new Date(now - 400 * DAY).toISOString().slice(0, 10);
    const left = Object.fromEntries(['daily', 'tool_daily', 'counts'].map((t) => [t, (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE day < ?`).get(cutoff) as Row).n]));
    expect(left).toEqual({ daily: 0, tool_daily: 0, counts: 0 });
  });

  it('does not claim "kept 1 day" for someone who had Unique PDF long before 1.3.0', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Installed in August with 1.2.0. The background worker only notes the install time on a fresh install (since 1.3.0),
    // so after the update there is no installedAt and the age is unknown.
    vi.setSystemTime(Date.UTC(2026, 11, 1, 9));
    const event = nextEvent({ ...INITIAL_USAGE_STATE, consent: 'on', id: ID }, { version: '1.3.0' }, Date.now());
    await send(event);
    vi.setSystemTime(Date.UTC(2026, 11, 2, 9));
    await call(`/u?id=${ID}&v=1.3.0`);
    const s = await stats(30);
    expect(event!.ag, 'an unknown age must not be sent as 0 days').toBeUndefined();
    expect({ avgLifeDays: s.totals.avgLifeDays, buckets: s.lifeBuckets }).toEqual({ avgLifeDays: 0, buckets: [] });
  });

  it('guard: a report without an install date never erases a known one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 1, 9));
    await send({ ev: 'install', id: ID, v: '1.3.0', ag: 0 });
    vi.setSystemTime(Date.UTC(2026, 11, 11, 9));
    await send({ ev: 'active', id: ID, v: '1.3.0', ag: 10 });
    await send({ ev: 'usage', id: ID, v: '1.3.0', q: 1 }); // 'usage' reports never carry an age
    await call(`/u?id=${ID}&v=1.3.0`);
    expect((await stats(30)).totals.avgLifeDays).toBe(10);
  });

  it('averages daily users over the days with data, not over days before the tracker existed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // Ten users every day for the first 10 days of the tracker.
    for (let day = 0; day < 10; day++) {
      vi.setSystemTime(Date.UTC(2026, 10, 10 + day, 12));
      for (let user = 0; user < 10; user++) await send({ ev: day ? 'active' : 'install', id: String(user).repeat(32), v: '1.3.0' });
    }
    const averages = Object.fromEntries(await Promise.all([7, 30, 90, 365].map(async (d) => [d, (await stats(d)).range.avgUsers])));
    expect(averages).toEqual({ 7: 10, 30: 10, 90: 10, 365: 10 });
  });
});
