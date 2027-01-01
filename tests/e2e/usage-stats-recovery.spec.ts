/**
 * Regression tests for the optional usage stats (the tracker is always mocked).
 */
import type { Page, Route } from '@playwright/test';
import { addFiles, expect, openTool, pdfFile, test } from './fixtures';
import { installFakeLanguageModel } from './fakeAi';
import { makeProsePdf, makeTextPdf } from '../helpers/fixtures';

const TRACKER = 'https://unique-pdf.shahriarahmed614.workers.dev';
const OK = { status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"ok":true}' };
type Report = { ev: string; id: string; t?: Record<string, number>; q?: number };

const usageState = (app: Page) => app.evaluate(async () => (await chrome.storage.local.get('usageStats')).usageStats as { consent: string; id: string; counts: { t: Record<string, number>; q: number } } | undefined);

async function finishTask(app: Page): Promise<void> {
  await openTool(app, 'rotate');
  await addFiles(app, [pdfFile('a.pdf', await makeTextPdf({ pages: 1 }))]);
  await expect(app.getByTestId('page-card')).toHaveCount(1);
  await app.getByRole('button', { name: 'Rotate 180°' }).click();
  await app.getByTestId('primary-action').click();
  await expect(app.getByTestId('result-panel')).toBeVisible();
}

const toggle = (app: Page) => app.getByRole('switch', { name: /Share anonymous usage stats/ });
const goto = (app: Page, hash: string) => app.evaluate((h) => { location.hash = h; }, hash);

test.describe('usage stats', () => {
  test.afterEach(async ({ app }) => {
    await app.context().unroute(`${TRACKER}/**`);
    if (!app.isClosed()) await app.evaluate(() => chrome.storage.local.remove(['usageStats', 'reviewPrompt'])).catch(() => undefined);
  });

  test('stats can be turned off while a report is waiting for a server that does not answer', async ({ app }) => {
    let arrived = 0;
    await app.context().route(`${TRACKER}/**`, () => { arrived++; /* never answered: a connection that hangs */ });
    await goto(app, '#/settings');
    await toggle(app).click();
    await expect(toggle(app)).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => arrived).toBe(1);
    await toggle(app).click();
    await expect(toggle(app)).toHaveAttribute('aria-checked', 'false', { timeout: 5000 });
    expect((await usageState(app))?.id).toBe('');
  });

  test('"Clear all local data" finishes while a report is waiting for a server that does not answer', async ({ app }) => {
    let arrived = 0;
    await app.context().route(`${TRACKER}/**`, () => { arrived++; });
    await goto(app, '#/settings');
    await toggle(app).click();
    await expect.poll(() => arrived).toBe(1);
    await app.getByTestId('clear-all-data').click();
    await app.getByRole('dialog').getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(app.getByText('All local data was cleared.')).toBeVisible({ timeout: 5000 });
  });

  test('a report whose answer was lost (popup closed) is not counted twice', async ({ app, extensionId }) => {
    const delivered: Report[] = [];
    let hold = false;
    await app.context().route(`${TRACKER}/**`, async (route: Route) => {
      delivered.push(JSON.parse(route.request().postData() ?? '{}') as Report); // the server has it now
      if (hold) await new Promise((r) => setTimeout(r, 1500));
      await route.fulfill(OK).catch(() => undefined); // the page may be gone
    });
    await goto(app, '#/settings');
    await toggle(app).click();
    await expect.poll(() => delivered.length).toBe(1);
    await expect.poll(async () => app.evaluate(async () => ((await chrome.storage.local.get('usageStats')).usageStats as { registered: boolean }).registered)).toBe(true);
    await finishTask(app);
    await expect.poll(async () => (await usageState(app))?.counts.t.rotate).toBe(1);
    // The next day: a report is due as soon as Unique PDF is opened. The app's tab is
    // left first, or what it is still writing would replace the day set here.
    await app.goto(`chrome-extension://${extensionId}/THIRD_PARTY_NOTICES.txt`);
    await app.evaluate(async () => {
      const { usageStats } = await chrome.storage.local.get('usageStats');
      await chrome.storage.local.set({ usageStats: { ...(usageStats as object), lastActiveDay: '2020-01-01' } });
    });
    delivered.length = 0;
    hold = true;
    // The toolbar popup sends it and closes (a tool was picked) before the answer arrives.
    const popup = await app.context().newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup.html`);
    await expect.poll(() => delivered.length).toBe(1);
    await popup.close();
    hold = false;
    // The app tab opens and sends what is due.
    await app.goto(`chrome-extension://${extensionId}/app.html#/`);
    await app.waitForTimeout(3000);
    const unique = [...new Map(delivered.map((r, i) => [(r as { r?: string }).r ?? i, r])).values()]; // a report id, if there is one, makes a repeat harmless
    const total = unique.reduce((n, r) => n + (r.t?.rotate ?? 0), 0);
    expect(total, `reports: ${JSON.stringify(delivered.map((r) => ({ ev: r.ev, t: r.t })))}`).toBe(1);
  });

  test('passage searches (not AI) are not reported as Unique AI questions', async ({ app }) => {
    await app.context().route(`${TRACKER}/**`, (route: Route) => route.fulfill(OK));
    await goto(app, '#/settings');
    await toggle(app).click();
    await expect.poll(async () => (await usageState(app))?.consent).toBe('on');
    await installFakeLanguageModel(app, 'none');
    await app.reload();
    await openTool(app, 'ai-chat');
    await addFiles(app, [pdfFile('report.pdf', await makeProsePdf())]);
    await expect(app.getByTestId('chat-status-line')).toHaveText('Search mode');
    await app.getByTestId('chat-input').fill('warehouses');
    await app.getByTestId('chat-input').press('Enter');
    await expect(app.getByTestId('chat-results')).toBeVisible();
    await expect.poll(async () => (await usageState(app))?.counts.t['ai-chat']).toBe(1);
    expect((await usageState(app))?.counts.q).toBe(0);
  });
});
