/**
 * Regression tests for the AI engine (retrieval, chat, citations, quick summary, summarizer).
 */
import { describe, expect, it } from 'vitest';
import { createStreamAccumulator } from '../../src/ai/chunk';
import { DocumentChat, citedPages } from '../../src/ai/chat';
import { extractiveSummary } from '../../src/ai/extractive';
import { parseSummaryBlocks } from '../../src/ai/markdown';
import { buildIndex, buildPassages, search, selectContext } from '../../src/ai/retrieval';
import { suggestQuestions } from '../../src/ai/suggestions';
import { summarizeDocument } from '../../src/ai/summarizer';
import { cleanExtractedText } from '../../src/ai/text';

/** 60 pages about a town; a short appendix (pages 58-60) is the only place with words such as "document" and "points". */
const BOOK = Array.from({ length: 60 }, (_, i) =>
  i < 57
    ? `Chapter ${i + 1} tells how the harbour town of Eastmere rebuilt its lighthouse after the storm. The council asked the shipwrights to repair the fishing boats first, because the winter catch feeds most families. Volunteers carried stone from the quarry and the masons finished the tower before the first frost.`
    : `Appendix ${i - 56}. This document lists 5 reference points and key terms used by the surveyors. Each bullet explains one term in simple words.`,
);
const book = buildIndex(buildPassages(BOOK));

describe('questions about the whole document', () => {
  for (const question of ['Summarize this document in 5 bullet points', 'What are the key takeaways?', 'Explain this document in simple terms']) {
    it(`gives "${question}" passages from the whole document`, () => {
      // These are the questions the tool itself suggests.
      expect([...suggestQuestions(BOOK.join('\n')), { text: 'What are the key takeaways?' }, { text: 'Explain this document in simple terms' }].map((s) => s.text)).toContain(question);
      const pages = selectContext(book, question, 1200).passages.map((p) => p.page);
      expect(pages, `pages: ${pages.join(', ')}`).toContain(1);
      expect(pages.filter((p) => p > 1 && p < 50).length, `pages: ${pages.join(', ')}`).toBeGreaterThan(2);
    });
  }

  it('"summarize this" after another question is not limited to the topic of that question', async () => {
    const pages = BOOK.map((p, i) => (i === 29 ? 'The insurance claim for the slipway was settled for 90,000 crowns in May.' : p));
    let prompt = '';
    const session = (): LanguageModelSession => ({
      contextWindow: 2600,
      measureContextUsage: async (t) => Math.ceil(t.length / 4),
      prompt: async (t) => ((prompt = t), 'ok'),
      clone: async () => session(),
      destroy() {},
    });
    const chat = new DocumentChat({ availability: async () => 'available', create: async () => session() });
    await chat.ask({ question: 'summarize this', history: [{ role: 'user', content: 'How was the insurance claim settled?' }, { role: 'assistant', content: 'For 90,000 crowns [p. 30].' }], index: buildIndex(buildPassages(pages)), fileName: 'a.pdf', pageCount: 60 });
    const sent = [...prompt.matchAll(/^\[p\. (\d+)\]/gm)].map((m) => Number(m[1]));
    expect(sent.length, `pages: ${sent.join(', ')}`).toBeGreaterThan(3);
  });
});

// The same request in the other two reply languages the chat offers. Only page 58 uses the words of the request.
const LONG = {
  es: Array.from({ length: 60 }, (_, i) => (i === 57 ? 'Este documento termina con un resumen de los puntos clave.' : `El capítulo ${i + 1} cuenta cómo el pueblo reparó su faro después de la tormenta. El concejo pidió a los carpinteros que arreglaran primero los barcos de pesca, porque la captura del invierno alimenta a casi todas las familias.`)),
  ja: Array.from({ length: 60 }, (_, i) => (i === 57 ? 'この文書は要点の要約で終わります。' : `第${i + 1}章では、嵐の後に町が灯台を修理した様子を伝えます。議会は冬の漁が多くの家族を支えるため、漁船の修理を先に頼みました。`)),
};
describe('questions about the whole document in Spanish and Japanese', () => {
  for (const [language, question] of [
    ['es', 'Resume este documento en 5 puntos'],
    ['es', '¿De qué trata este documento?'],
    ['ja', 'この文書を5つの箇条書きで要約してください'],
    ['ja', '要約して'],
  ] as const) {
    it(`gives "${question}" passages from the whole document`, () => {
      const pages = selectContext(buildIndex(buildPassages(LONG[language])), question, 1200).passages.map((p) => p.page);
      expect({ opening: pages.includes(1), middle: pages.some((p) => p > 20 && p <= 40), pages }).toMatchObject({ opening: true, middle: true });
    });
  }
  it('"Summarize this contract" is not limited to the pages that repeat the word "contract"', () => {
    const contract = BOOK.map((p, i) => (i >= 40 && i < 57 ? `Clause ${i + 1}. The contract ends when either contract partner cancels the contract in writing.` : p));
    const pages = selectContext(buildIndex(buildPassages(contract)), 'Summarize this contract', 900).passages.map((p) => p.page);
    expect({ opening: pages.includes(1), middle: pages.some((p) => p > 10 && p < 40), pages }).toMatchObject({ opening: true, middle: true });
  });
});

/** They protect against a rule that goes too far. */
describe('guards: questions about one place or topic still search', () => {
  const law = buildIndex(buildPassages(BOOK.map((p, i) => (i === 22 ? 'Article 5 sets the delivery deadline at thirty days.' : p))));
  for (const question of ['Explain Article 5', 'Summarize article 5', 'What does article 5 say about delivery?']) {
    it(`"${question}" reaches the page with Article 5`, () => {
      expect(selectContext(law, question, 1200).passages.map((p) => p.page)).toContain(23);
    });
  }
  it('a question in another language does not search for its filler words', () => {
    const names = buildIndex(buildPassages(BOOK.map((p, i) => (i === 40 ? 'The de facto head of the El Dorado guild was Maria de la Cruz.' : p))));
    expect(selectContext(names, '¿Cuál es el plazo de la entrega?', 1200).mode).toBe('overview');
  });
});

describe('search terms', () => {
  const withPage = (page: number, text: string) => buildIndex(buildPassages(BOOK.map((p, i) => (i === page - 1 ? text : p))));
  for (const [question, text] of [
    ['When does it expire?', 'The licence expired on 30 June 2026.'],
    ['Did they merge?', 'Both guilds merged in the spring.'],
    ['Who can approve expenses?', 'Spending was approved by the mayor.'],
    ['What is planned?', 'The plan covers three new piers.'],
  ] as const) {
    it(`finds other forms of the word: "${question}" → "${text}"`, () => {
      expect(search(withPage(23, text), question)[0]?.passage.page).toBe(23);
    });
  }
  for (const [question, text] of [
    ['When did he die?', 'The founder would die in 1931, aged 80.'],
    ['Who is his son?', 'His son Peter inherited the shipyard.'],
    ['What is MIT?', 'MIT stands for Marine Institute of Technology.'],
    ['What does DES mean?', 'DES is the old encryption standard.'],
  ] as const) {
    it(`does not drop English words that are stop words in other languages: "${question}"`, () => {
      expect(search(withPage(23, text), question)[0]?.passage.page).toBe(23);
    });
  }
});

describe('citations', () => {
  it('links lists with a serial comma', () => {
    expect(citedPages('Sales grew in every region [p. 4, 5, and 6].', 20)).toEqual([4, 5, 6]);
    expect(citedPages('Sales grew [p. 4, p. 5, and p. 6].', 20)).toEqual([4, 5, 6]);
  });
  it('does not reduce a long range to its first page', () => {
    expect(citedPages('The method is described in detail [pp. 1–12].', 20)).toContain(12);
  });
  it('links Japanese ranges', () => {
    expect(citedPages('売上は増加しました［3-5ページ］。', 20)).toEqual([3, 4, 5]);
    expect(citedPages('売上は増加しました［p. 3～5］。', 20)).toEqual([3, 4, 5]);
  });
});

describe('quick summary', () => {
  it('returns something for documents without full sentences (forms, invoices, slides)', () => {
    // As the tool does it: the page text goes through cleanExtractedText, which joins the lines.
    const invoice = cleanExtractedText(Array.from({ length: 40 }, (_, i) => `Item ${i + 1} Steel bolt M${i + 4} Qty ${i + 2} Price ${(i + 1) * 3}.50`).join('\n'));
    expect(extractiveSummary(invoice, { sentences: 6 }).length).toBeGreaterThan(0);
  });
  it('returns something for text without punctuation', () => {
    const run = 'the lighthouse keeper wrote about storms ships and repairs without ever using a full stop '.repeat(40);
    const out = extractiveSummary(run, { sentences: 6 });
    expect(out.length).toBeGreaterThan(0);
    expect(Math.max(...out.map((s) => s.length))).toBeLessThanOrEqual(700);
  });
});

describe('streams and markdown', () => {
  it('keeps the whole answer when the second chunk happens to start with the first one', () => {
    // Digits are separate tokens, and Chrome can put several tokens in one chunk (speculative decoding).
    const add = createStreamAccumulator();
    let text = '';
    for (const chunk of ['1', '1 warehouses', ' were merged', ' in May [p. 2].']) text = add(chunk);
    expect(text).toBe('11 warehouses were merged in May [p. 2].');
  });
  it('keeps table rows and code lines apart', () => {
    expect(parseSummaryBlocks('| Item | Cost |\n| --- | --- |\n| Rent | 900 |\n| Power | 120 |').length).toBeGreaterThan(1);
    const code = parseSummaryBlocks('```\nline one\nline two\n```').flatMap((b) => b.inline.map((i) => i.text)).join('\n');
    expect(code).not.toContain('``');
  });
});

describe('summarizer errors', () => {
  const failing = (name: string, message: string): SummarizerStatic => ({
    availability: async () => 'available',
    create: async () => ({
      inputQuota: 6000,
      measureInputUsage: async (t) => Math.ceil(t.length / 4),
      summarize: async () => '',
      summarizeStreaming: () =>
        new ReadableStream<string>({
          start(controller) {
            controller.enqueue('* Revenue grew 18%');
            setTimeout(() => controller.error(new DOMException(message, name)), 5);
          },
        }),
      destroy() {},
    }),
  });
  const run = async (name: string, message: string) => {
    const error = await summarizeDocument(['A short page of text.'], { style: 'key-points', length: 'medium', outputLanguage: 'en' }, {}, undefined, failing(name, message)).catch((e: unknown) => e);
    return (error as Error).message;
  };
  // Names and messages from Chromium's third_party/blink/renderer/modules/ai/exception_helpers.cc
  it('does not blame the page range when the summary itself hit the output limit', async () => {
    expect(await run('QuotaExceededError', 'The response exceeded output limits and was truncated.')).not.toMatch(/section of this document is too long/i);
  });
  it('does not blame the language when Chrome stopped a low-quality answer', async () => {
    expect(await run('NotSupportedError', 'The model attempted to output text with low quality, and was prevented from doing so.')).not.toMatch(/combination of language/i);
  });
  it('explains filtered and unknown failures in plain words', async () => {
    expect(await run('NotReadableError', 'The execution yielded an unsafe response.')).not.toMatch(/execution yielded/i);
    expect(await run('UnknownError', 'Other generic failures occurred.')).not.toMatch(/generic failures/i);
  });
});
