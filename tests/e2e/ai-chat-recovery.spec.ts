/**
 * Regression tests for Chat with PDF.
 */
import type { Page } from '@playwright/test';
import { addFiles, expect, openTool, pdfFile, test } from './fixtures';
import { installFakeLanguageModel, lmCalls } from './fakeAi';
import { makeProsePdf } from '../helpers/fixtures';

interface FakeOptions {
  /** The stream sends some text, then fails with this DOMException (names and messages as in Chromium's exception_helpers.cc). */
  failWith?: { name: string; message: string };
}

/**
 * A stand-in for the Prompt API whose sessions can die, as in Chromium: when the model is replaced or removed,
 * AILanguageModel::ForkInternal answers clone() with InvalidStateError "The session cannot be cloned.", for good,
 * while LanguageModel.create() gives a new working session.
 */
async function installModel(page: Page, options: FakeOptions = {}): Promise<void> {
  await page.addInitScript((o) => {
    let generation = 0;
    const w = window as unknown as { __killSessions: () => void; __created: number };
    w.__killSessions = () => { generation++; };
    w.__created = 0;
    const session = (born: number): Record<string, unknown> => ({
      contextWindow: 9216,
      measureContextUsage: async (t: string) => {
        if (born !== generation) throw new DOMException('The usage cannot be calculated.', 'OperationError');
        return Math.ceil(t.length / 4);
      },
      clone: async () => {
        if (born !== generation) throw new DOMException('The session cannot be cloned.', 'InvalidStateError');
        return session(born);
      },
      promptStreaming: () => new ReadableStream<string>({
        async start(controller) {
          controller.enqueue('Revenue was 412 million dollars [p. 1].');
          await new Promise((r) => setTimeout(r, 60));
          if (o.failWith) controller.error(new DOMException(o.failWith.message, o.failWith.name));
          else controller.close();
        },
      }),
      destroy() {},
    });
    Object.defineProperty(window, 'LanguageModel', {
      configurable: true,
      value: { availability: async () => 'available', create: async () => { w.__created++; return session(generation); } },
    });
  }, options);
}

async function openChat(app: Page, bytes: Uint8Array, name = 'report.pdf') {
  await app.reload();
  await openTool(app, 'ai-chat');
  await addFiles(app, [pdfFile(name, bytes)]);
}

async function ask(app: Page, question: string) {
  const input = app.getByTestId('chat-input');
  await expect(input).toBeEnabled();
  await input.fill(question);
  await input.press('Enter');
}

const last = (app: Page) => app.getByTestId('chat-assistant-message').last();

test.describe('Chat with PDF', () => {
  test('the suggested summary question gives the model the opening and pages from the whole document', async ({ app }) => {
    await installFakeLanguageModel(app, 'available');
    // 60 pages; only pages 40 and later contain words such as "document" or "points".
    const pages = Array.from({ length: 60 }, (_, i) => [
      `Chapter ${i + 1} describes how the harbour town of Eastmere rebuilt its lighthouse and its fishing fleet after the storm.`,
      'The council asked the shipwrights to repair the boats first, because the winter catch feeds most families.',
      'Volunteers carried stone from the quarry, and the masons finished the tower before the first frost.',
      ...(i >= 39 ? ['Appendix: this document lists 5 reference points used by the surveyors, see bullet 5 of the document register.'] : []),
    ]);
    await openChat(app, await makeProsePdf({ pages, title: 'Eastmere' }));
    await app.getByTestId('chat-suggestion').first().click();
    await expect(last(app)).toHaveAttribute('data-status', 'done');
    const prompt = (await lmCalls(app)).at(-1)!;
    expect(prompt).toContain('Question: Summarize this document in 5 bullet points');
    const sent = [...new Set([...prompt.matchAll(/^\[p\. (\d+)\]/gm)].map((m) => Number(m[1])))];
    expect(sent, `pages given to the model: ${sent.join(', ')}`).toContain(1);
    expect(sent.filter((p) => p < 40).length, `pages given to the model: ${sent.join(', ')}`).toBeGreaterThan(5);
  });

  test('trying again works after the model session was lost', async ({ app }) => {
    await installModel(app);
    await openChat(app, await makeProsePdf());
    await ask(app, 'What was the revenue?');
    await expect(last(app)).toHaveAttribute('data-status', 'done');
    await app.evaluate(() => (window as unknown as { __killSessions: () => void }).__killSessions());
    await ask(app, 'What was the revenue again?');
    await expect(last(app)).toHaveAttribute('data-status', /done|error/);
    // The message says "Try again in a moment", so trying again must be able to work.
    if ((await last(app).getAttribute('data-status')) === 'error') await last(app).getByTestId('chat-regenerate').click();
    await expect(last(app)).toHaveAttribute('data-status', 'done', { timeout: 4000 });
  });

  for (const c of [
    { what: 'an answer that hit the output limit', name: 'QuotaExceededError', message: 'The response exceeded output limits and was truncated.', wrong: /question is too long/i },
    { what: 'a halted repetitive answer', name: 'NotSupportedError', message: 'The model attempted to output text with low quality, and was prevented from doing so.', wrong: /doesn’t support this language/i },
    { what: 'a filtered answer', name: 'NotReadableError', message: 'The execution yielded an unsafe response.', wrong: /The execution yielded/i },
  ]) {
    test(`explains ${c.what} correctly`, async ({ app }) => {
      await installModel(app, { failWith: { name: c.name, message: c.message } });
      await openChat(app, await makeProsePdf());
      await ask(app, 'What was the revenue?');
      await expect(last(app)).toHaveAttribute('data-status', 'error');
      await expect(last(app).getByTestId('chat-error')).toBeVisible();
      await expect(last(app).getByTestId('chat-error')).not.toHaveText(c.wrong, { timeout: 1500 });
    });
  }

  test('search mode says so when nothing in the document matches', async ({ app }) => {
    await installFakeLanguageModel(app, 'none');
    await openChat(app, await makeProsePdf());
    await ask(app, 'penguins in Antarctica');
    await expect(last(app)).toHaveAttribute('data-status', 'done');
    await expect(last(app)).not.toContainText('These passages match your question best', { timeout: 1500 });
  });

  test('a short text PDF is not described as a scan', async ({ app }) => {
    await installFakeLanguageModel(app, 'available');
    await openChat(app, await makeProsePdf({ pages: [['Gift voucher for Maria Lopez: two nights at Hotel Sol, valid until 30 June 2027.']], title: 'Voucher' }));
    await expect(app.getByTestId('chat-panel')).toBeVisible();
    await expect(app.getByText(/seems to contain scanned images/)).toHaveCount(0, { timeout: 1500 });
    await expect(app.getByTestId('chat-input')).toBeEnabled({ timeout: 3000 });
  });

  test('shows the whole answer when the second chunk starts with the first one', async ({ app }) => {
    await app.addInitScript(() => {
      const session = (): Record<string, unknown> => ({
        contextWindow: 9216,
        measureContextUsage: async (t: string) => Math.ceil(t.length / 4),
        clone: async () => session(),
        // Digits are separate tokens, and Chrome can put several tokens in one chunk.
        promptStreaming: () => new ReadableStream<string>({
          start(controller) {
            for (const chunk of ['1', '1 warehouses', ' were merged', ' in May [p. 2].']) controller.enqueue(chunk);
            controller.close();
          },
        }),
        destroy() {},
      });
      Object.defineProperty(window, 'LanguageModel', { configurable: true, value: { availability: async () => 'available', create: async () => session() } });
    });
    await openChat(app, await makeProsePdf());
    await ask(app, 'How many warehouses were merged?');
    await expect(last(app)).toHaveAttribute('data-status', 'done');
    await expect(last(app).getByTestId('chat-answer')).toContainText('11 warehouses were merged in May', { timeout: 1500 });
  });

  test('Regenerate right after changing the reply language still asks Unique AI', async ({ app }) => {
    await app.addInitScript(() => {
      const session = (): Record<string, unknown> => ({
        contextWindow: 9216,
        measureContextUsage: async (t: string) => Math.ceil(t.length / 4),
        clone: async () => session(),
        promptStreaming: () => new ReadableStream<string>({ start(c) { c.enqueue('Revenue was 412 million dollars [p. 1].'); c.close(); } }),
        destroy() {},
      });
      let checks = 0;
      Object.defineProperty(window, 'LanguageModel', {
        configurable: true,
        value: { availability: async () => { if (checks++ > 0) await new Promise((r) => setTimeout(r, 1500)); return 'available'; }, create: async () => session() },
      });
    });
    await openChat(app, await makeProsePdf());
    await ask(app, 'What was the revenue?');
    await expect(last(app)).toHaveAttribute('data-status', 'done');
    await app.getByLabel('Reply language').selectOption('es');
    await expect(app.getByTestId('chat-status-line')).toHaveText('Getting ready…');
    const again = last(app).getByTestId('chat-regenerate');
    if (await again.isEnabled()) await again.click();
    await expect(app.getByTestId('chat-status-line')).toHaveText('Ready', { timeout: 5000 });
    await expect(last(app)).not.toContainText('not AI', { timeout: 1000 });
  });

  test('search results highlight the search words, not parts of other words or filler words', async ({ app }) => {
    await installFakeLanguageModel(app, 'none');
    await openChat(app, await makeProsePdf({ pages: [[
      'The current rent for the apartment is 900 euros and parents may apply for a discount.',
      'Tenants started paying in March. The torrent of complaints about heating has stopped now.',
      'Repairs are included in the monthly price according to the partial agreement we signed.',
    ]], title: 'Lease' }));
    await ask(app, 'How much is the rent?');
    await expect(app.getByTestId('chat-results')).toBeVisible();
    const marks = await app.getByTestId('chat-results').locator('mark').evaluateAll((els) => els.map((m) => `${/[\p{L}\p{N}]$/u.test(m.previousSibling?.textContent ?? '') ? '(inside a word) ' : ''}${m.textContent}`));
    expect(marks).toContain('rent');
    expect(marks.filter((m) => m !== 'rent')).toEqual([]);
  });
});
