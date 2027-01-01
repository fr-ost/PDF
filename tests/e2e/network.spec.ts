/**
 * The browser of these tests has no network. The tracker is live: a report
 * that a test leaves unanswered would otherwise reach it when the test ends
 * and be counted as a real user.
 */
import { expect, test } from './fixtures';

test('nothing a test does can reach the live tracker', async ({ app }) => {
  const reached = await app.evaluate(() => fetch('https://unique-pdf.shahriarahmed614.workers.dev/health', { cache: 'no-store' }).then((r) => r.status, () => 'no network'));
  expect(reached).toBe('no network');
});
