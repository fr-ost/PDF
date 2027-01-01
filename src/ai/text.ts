/** Text helpers for AI features (pure, no browser APIs beyond Intl). */
import { findDividers, isTight } from '../pdf/text/wordBreaks';

/** Minimal shape of a PDF.js text item. */
export interface TextItemish {
  str?: string;
  hasEOL?: boolean;
}

/** Joins PDF.js text items the way PDF.js itself does for copy/paste. */
export function pageTextFromItems(items: TextItemish[]): string {
  let out = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    out += item.str;
    if (item.hasEOL) out += '\n';
  }
  return out;
}

/**
 * Normalises extracted PDF text for language models: puts divided words
 * together again, turns soft line breaks into spaces where there should be one,
 * and keeps paragraph breaks after sentence-ending punctuation.
 */
export function cleanExtractedText(text: string): string {
  const lines = text.trim().split(/\s*\n\s*/);
  const goesOn = lines.map((line, i) => i + 1 < lines.length && isTight(line, lines[i + 1]!));
  const [isDivider] = findDividers([lines.map((line, i) => ({ text: line, isTight: goesOn[i]! }))]);
  return lines
    .map((line, i) => {
      if (isDivider![i]) return line.slice(0, -1);
      if (/[。！？]$/.test(line) || (/[.!?:;]$/.test(line) && !goesOn[i])) return `${line}\n`;
      return goesOn[i] ? line : `${line} `;
    })
    .join('')
    .replace(/\u00ad/g, '')
    .replace(/[ \t\f\v\u00a0]{2,}/g, ' ')
    .trim();
}

let wordSegmenter: Intl.Segmenter | null = null;
function words(): Intl.Segmenter {
  wordSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
  return wordSegmenter;
}

export function countWords(text: string): number {
  let n = 0;
  for (const seg of words().segment(text)) if (seg.isWordLike) n++;
  return n;
}

export function wordTokens(text: string): string[] {
  const out: string[] = [];
  for (const seg of words().segment(text)) if (seg.isWordLike) out.push(seg.segment.toLowerCase());
  return out;
}

let sentenceSegmenter: Intl.Segmenter | null = null;
export function splitSentences(text: string): string[] {
  sentenceSegmenter ??= new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const out: string[] = [];
  for (const seg of sentenceSegmenter.segment(text)) {
    const s = seg.segment.trim();
    if (s) out.push(s);
  }
  return out;
}
