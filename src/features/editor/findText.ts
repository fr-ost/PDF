/** Finds text the way someone means it: typographic quotes, dashes and special spaces count as the plain ones. */
export interface FindOptions {
  matchCase?: boolean;
  wholeWords?: boolean;
}

const VARIANTS: readonly [RegExp, string][] = [
  [/['\u2018\u2019\u201a\u02bc]/, "['\u2018\u2019\u201a\u02bc]"],
  [/["\u201c\u201d\u201e]/, '["\u201c\u201d\u201e]'],
  [/[-\u2010-\u2014\u2212]/, '[-\u2010-\u2014\u2212]'],
  [/\s/, '\\s'],
];

/** Start and end of every occurrence, from left to right. */
export function findAll(text: string, query: string, { matchCase, wholeWords }: FindOptions = {}): [number, number][] {
  if (!query) return [];
  const pattern = Array.from(query, (char) => VARIANTS.find(([variant]) => variant.test(char))?.[1] ?? char.replace(/[$()*+./?[\\\]^{|}]/, '\\$&')).join('');
  const bounded = wholeWords ? `(?<![\\p{L}\\p{N}_])${pattern}(?![\\p{L}\\p{N}_])` : pattern;
  return Array.from(text.matchAll(new RegExp(bounded, matchCase ? 'gu' : 'giu')), (match) => [match.index, match.index + match[0].length]);
}
