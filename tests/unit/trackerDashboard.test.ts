/**
 * The tracker's dashboard page, run in a document, with its numbers coming
 * from the real Worker and a real SQLite database.
 */
import { DatabaseSync } from 'node:sqlite';
// @ts-expect-error jsdom has no types here
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module
import worker from '../../tracker/worker.js';

const ORIGIN = 'https://tracker.example';
const DAY = 86_400_000;

function d1(db: DatabaseSync) {
  const make = (sql: string, args: unknown[] = []) => ({
    sql, args,
    bind: (...a: unknown[]) => make(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return {
    prepare: (sql: string) => make(sql),
    batch: async (stmts: { sql: string; args: unknown[] }[]) => stmts.map((s) => ({ meta: { changes: Number(db.prepare(s.sql).run(...(s.args as never[])).changes) } })),
  };
}

let env: { DB: ReturnType<typeof d1>; STATS_KEY?: string };
let page: { window: Window & { close: () => void } } | undefined;
const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(new URL(path, ORIGIN), init), env, { waitUntil: () => {} }) as Promise<Response>;
const send = (body: unknown) => call('/e', { method: 'POST', body: JSON.stringify(body) });
const id = (letter: string) => letter.repeat(32);

async function openDashboard(): Promise<Document> {
  page = new JSDOM(await (await call('/')).text(), { url: `${ORIGIN}/`, runScripts: 'dangerously', beforeParse: (w: { fetch: unknown }) => { w.fetch = call; } });
  return page!.window.document;
}
/** The small line under a number, e.g. "5 uses by 2 users". */
const note = (doc: Document, label: string) => [...doc.querySelectorAll('.kpi')].find((k) => k.querySelector('span')?.textContent === label)?.querySelector('em')?.textContent;

beforeEach(() => {
  env = { DB: d1(new DatabaseSync(':memory:')) };
});
afterEach(() => {
  page?.window.close();
  page = undefined;
  vi.useRealTimers();
});

describe('tracker dashboard', () => {
  it('asks for the password, says where it is set, and opens with the right one', async () => {
    env.STATS_KEY = 'the right one';
    const doc = await openDashboard();
    const field = () => doc.querySelector<HTMLInputElement>('input[type=password]');
    await vi.waitFor(() => expect(field()).not.toBeNull());
    expect(field()!.labels![0]!.textContent).toBe('Password');
    expect(doc.querySelector('form')!.textContent).toMatch(/STATS_KEY.*Variables and Secrets/s);
    expect(doc.querySelector('[role=alert]')).toBeNull();

    const enter = (password: string) => { field()!.value = password; doc.querySelector<HTMLButtonElement>('form button')!.click(); };
    enter('a wrong one');
    await vi.waitFor(() => expect(doc.querySelector('[role=alert]')?.textContent).toBe("That password didn't work."));
    enter('the right one');
    await vi.waitFor(() => expect(note(doc, 'Users today')).toBeDefined());

    doc.querySelector<HTMLElement>('#logout')!.click();
    await vi.waitFor(() => expect(field()).not.toBeNull());
  });

  it('writes one and more than one correctly', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2027, 0, 1, 12));
    await send({ ev: 'install', id: id('a'), v: '1.4.0', ag: 0, ai: 'available', t: { merge: 1 }, q: 1 });
    vi.setSystemTime(Date.UTC(2027, 0, 1, 12) + DAY);
    await call(`/u?id=${id('a')}&v=1.4.0`);
    let doc = await openDashboard();
    await vi.waitFor(() => expect(note(doc, 'Top tool')).toBe('1 use by 1 user'));
    expect(note(doc, 'All-time tasks')).toBe('1 AI question');
    expect(note(doc, 'Uninstalls')).toBe('1 today · avg kept 1 day');
    expect(note(doc, 'Chrome AI ready')).toBe('1 of 1 active install');
    page!.window.close();

    await send({ ev: 'install', id: id('b'), v: '1.4.0', ai: 'unavailable', t: { merge: 2 }, q: 3 });
    doc = await openDashboard();
    await vi.waitFor(() => expect(note(doc, 'Top tool')).toBe('3 uses by 2 users'));
    expect(note(doc, 'All-time tasks')).toBe('4 AI questions');
    expect(note(doc, 'Chrome AI ready')).toBe('1 of 2 active installs');
  });
});
