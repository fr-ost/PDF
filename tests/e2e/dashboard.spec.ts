/**
 * Regression test for the tracker dashboard (served from tracker/worker.js, no network).
 */
import { expect, test } from './fixtures';
// @ts-expect-error plain JS module
import worker from '../../tracker/worker.js';

test('the dashboard keeps showing the chosen period when an older, slower answer arrives late', async ({ app }) => {
  const page = await app.context().newPage();
  const html = await ((await worker.fetch(new Request('https://tracker.example/'), {}, {})) as Response).text();
  const statsFor = (days: number) => ({
    ok: true, at: new Date().toISOString(), days,
    today: { users: 1, tasks: 1, questions: 0, uiAvg: 1, installs: 0, uninstalls: 0 },
    totals: { installs: 1, active: 1, uninstalled: 0, tasks: 1, questions: 0, wau: 1, mau: 1, avgLifeDays: 0 },
    range: { tasks: days, questions: 0, installs: 0, updates: 0, uninstalls: 0, avgUsers: 1, uiAvg: 1 },
    series: [], tools: [], countries: [], platforms: [], versions: [], languages: [], ai: [], lifeBuckets: [], uninstallVersions: [], usageBuckets: [],
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.host !== 'tracker.example') return route.abort(); // charts from the CDN: the tables work without them
    if (url.pathname !== '/api/stats') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    const days = Number(url.searchParams.get('days'));
    if (days === 365) await new Promise((r) => setTimeout(r, 1200)); // a year is the slowest query
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(statsFor(days)) }).catch(() => undefined);
  });
  try {
    await page.goto('https://tracker.example/');
    await expect(page.locator('.kpis')).toContainText('30 in 30 days');
    await page.getByRole('button', { name: '1 year' }).click();
    await page.getByRole('button', { name: '7 days' }).click();
    await expect(page.locator('.kpis')).toContainText('7 in 7 days');
    await page.waitForTimeout(1800); // the answer for "1 year" arrives now
    await expect(page.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.kpis')).toContainText('7 in 7 days', { timeout: 1000 });
  } finally {
    await page.close();
  }
});
