/**
 * Finds a word the way a reader does. Documents store the same word in many
 * ways: with typographic quotes and dashes, with an accent as a character of
 * its own, hyphenated at the end of a line, or with its digits in groups.
 */

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
}

/** Where a match starts and ends in the text. */
export interface TextMatch {
  start: number;
  end: number;
}

/** A character with all the accents that belong to it. */
const CHARACTERS = /\P{M}\p{M}*|\p{M}+/gu;

/** One spelling for characters that look alike. */
const LOOKALIKES: [RegExp, string][] = [
  [/[`\u00b4\u02bc\u2018-\u201b\u2032]/g, "'"],
  [/[\u00ab\u00bb\u201c-\u201f\u2033]/g, '"'],
  [/[\u2010-\u2015\u2212]/g, '-'],
  [/\r/g, '\n'],
  [/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, ''], // invisible
];
const SOFT_HYPHEN = '\u00ad';

function fold(character: string, caseSensitive: boolean): string {
  let folded = character;
  for (const [pattern, plain] of LOOKALIKES) folded = folded.replace(pattern, plain);
  // Some letters have a partner in one direction only: ß becomes SS, but not the other way round.
  if (!caseSensitive) folded = folded.toLowerCase().toUpperCase().toLowerCase();
  return folded.normalize('NFKC');
}

/** The text in its plain spelling, and for each character of that where it comes from. */
function foldText(text: string, caseSensitive: boolean): { text: string; origin: (index: number) => TextMatch } {
  if (/^[\t\n\r -~]*$/.test(text)) return { text: fold(text, caseSensitive), origin: (index) => ({ start: index, end: index + 1 }) };
  let folded = '';
  const origins: TextMatch[] = [];
  for (const { 0: character, index } of text.matchAll(CHARACTERS)) {
    const plain = fold(character, caseSensitive);
    folded += plain;
    for (let i = 0; i < plain.length; i++) origins.push({ start: index, end: index + character.length });
  }
  return { text: folded, origin: (index) => origins[index]! };
}

/** What may stand between two letters of a word: a hyphen where the line ends. */
const HYPHENATION = '(?:-[^\\S\\n]*\\n\\s*|\\u00ad\\s*)?';
/** The same, but spaces may also stand there. */
const SPACE = '(?:-[^\\S\\n]*\\n|[\\s\\u00ad])*';
const WORD_START = '(?<![\\p{L}\\p{N}])';
const WORD_END = '(?![\\p{L}\\p{N}])';

const isWordCharacter = (character: string | undefined): boolean => /^[\p{L}\p{N}]/u.test(character ?? '');
const isDigit = (character: string): boolean => /^\p{N}/u.test(character);

/** Old LaTeX files draw an accent and its letter one after the other: M¨uller. */
const DRAWN_ACCENTS: Record<string, string> = { '\u0300': "'", '\u0301': "'", '\u0302': '\u02c6', '\u030c': '\u02c7' };

function characterPattern(character: string): string {
  const escaped = character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const [letter, mark, ...more] = character.normalize('NFD');
  if (!mark || more.length) return escaped;
  const accent = DRAWN_ACCENTS[mark] ?? mark;
  return `(?:${escaped}|\\s*${accent}\\s*${letter}|${letter}\\s*${accent})`;
}

/** Numbers of six and more digits are often printed in groups: 1234 5678. Shorter ones would match too much. */
function isInLongNumber(word: string[], index: number): boolean {
  if (!isDigit(word[index]!) && !isDigit(word[index - 1]!)) return false;
  let [start, end] = [index, index];
  while (isWordCharacter(word[start - 1])) start--;
  while (isWordCharacter(word[end])) end++;
  return end - start >= 6;
}

function searchPattern(query: string, { caseSensitive, wholeWord }: SearchOptions): RegExp | undefined {
  const words = query
    .split(/\s+/)
    .map((word) => (word.match(CHARACTERS) ?? []).flatMap((character) => fold(character, caseSensitive).match(CHARACTERS) ?? []).filter((character) => character !== SOFT_HYPHEN))
    .filter((word) => word.length > 0);
  if (words.length === 0) return undefined;
  const mayHaveSpace = (word: string[], i: number): boolean => !isWordCharacter(word[i]) || !isWordCharacter(word[i - 1]) || isInLongNumber(word, i);
  let pattern = words.map((word) => word.map((character, i) => (i === 0 ? '' : mayHaveSpace(word, i) ? SPACE : HYPHENATION) + characterPattern(character)).join('')).join(SPACE);
  if (wholeWord) pattern = WORD_START + pattern + WORD_END;
  // Some files have spaces in the middle of words, others set the letters wide apart: J O H N.
  const all = words.flat();
  if (all.length > 2 && all.some((character) => /^\p{L}/u.test(character))) pattern += `|${WORD_START}${all.map(characterPattern).join(SPACE)}${WORD_END}`;
  return new RegExp(pattern, 'gu');
}

/** Tells all places of a word in a text. */
export type TextFinder = (text: string) => TextMatch[];

export function textFinder(query: string, options: SearchOptions): TextFinder {
  const pattern = searchPattern(query, options);
  if (!pattern) return () => [];
  return (text) => {
    const folded = foldText(text, options.caseSensitive);
    return Array.from(folded.text.matchAll(pattern), ({ 0: match, index }) => ({ start: folded.origin(index).start, end: folded.origin(index + match.length - 1).end }));
  };
}

/** An address as people write it: with spaces and accents instead of codes. */
export function readableAddress(address: string): string {
  return address.replace(/\+/g, ' ').replace(/(?:%[0-9a-f]{2})+/gi, (codes) => {
    try {
      return decodeURIComponent(codes);
    } catch {
      return codes;
    }
  });
}
