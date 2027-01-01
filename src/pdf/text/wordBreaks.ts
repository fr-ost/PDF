/** Where lines can end, and what belongs between two lines when they become one: a space, nothing, or not even the hyphen that is there. */

// --- Places to break ------------------------------------------------------------------

const WIDE = /^[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const NOT_FIRST = /^[、。，．！？：；）」』】》〉・ー々!),.:;?\]}]/;
const NOT_LAST = /^[（「『【《〈([{]/;

/** Chinese, Japanese and Korean lines can end between any two letters, but punctuation stays where it belongs. */
export const breaksBetween = (text: string, next: string): boolean => (WIDE.test(text) || WIDE.test(next)) && !NOT_FIRST.test(next) && !NOT_LAST.test(text);

/** Thai, Lao, Burmese and Khmer have spaces between phrases only, but lines end between words. */
const PHRASAL = String.raw`\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff`;
const ENDS_PHRASAL = new RegExp(`[${PHRASAL}]$`);
const STARTS_PHRASAL = new RegExp(`^[${PHRASAL}]`);

/** Which of these letters are the last ones of words in such a script. */
export function endsOfWords(letters: readonly string[]): Set<number> {
  const ends = new Set<number>();
  if (!letters.some((letter) => STARTS_PHRASAL.test(letter))) return ends;
  const starts = new Set(Array.from(new Intl.Segmenter('th', { granularity: 'word' }).segment(letters.join('')), ({ index }) => index));
  let at = 0;
  letters.forEach((letter, i) => {
    at += letter.length;
    if (starts.has(at) && ENDS_PHRASAL.test(letter) && STARTS_PHRASAL.test(letters[i + 1]!)) ends.add(i);
  });
  return ends;
}

// --- Spaces ---------------------------------------------------------------------------

/** Chinese and Japanese have no spaces between words, and lines end anywhere. */
const IDEOGRAPH = String.raw`\u2e80-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uff9f`;
const ENDS_IDEOGRAPHIC = new RegExp(`[${IDEOGRAPH}]$`);
const STARTS_IDEOGRAPHIC = new RegExp(`^[${IDEOGRAPH}]`);
/** Justified lines are spread between these letters as well as at their spaces. */
export const spreadsBetween = (text: string, next: string): boolean => ENDS_IDEOGRAPHIC.test(text) || STARTS_IDEOGRAPHIC.test(next);

/** Chinese or Japanese with spaces around the words of other scripts. */
const SPACED_MIX = new RegExp(`[${IDEOGRAPH}] [A-Za-z\\d]|[A-Za-z\\d] [${IDEOGRAPH}]`);

/** "short- and long-term": the hyphen stands for the rest of a word. */
const SUSPENDED = /^(?:and|or|to|und|oder|bis|et|ou|y|e|o)$/i;
/** A hyphen right behind a word, and the same with a dash or slash. */
const HYPHENATED = /[\p{L}\p{M}\p{N}.)\]%”’"'…\ufffd][-\u00ad\u2010\u2011]$/u;
const ENDS_JOINED = /[\p{L}\p{M}\p{N}.)\]%”’"'…][\u2013\u2014/]$/u;
const STARTS_WORD = /^[\p{L}\p{N}([“‘„«"'$€£¥#<]/u;

const WEB_ADDRESS = /^\W*(?:https?:|www\.)|:\/\//;
/** Words that come after an address, not in it. */
const SMALL_WORD = /^(?:a|an|and|are|as|at|by|for|from|if|in|is|it|of|on|or|that|the|to|was|we|when|which|with|you|und|oder|für|et|ou|pour|y|o|para)$/i;
/** The rest of an address looks like one, but not like a new one, a date or "and/or". */
const ADDRESS_REST = /^(?!https?:|www\.|\d{1,2}\/\d{1,2}\b|(?:and|und|et|y)\/)[\p{L}\p{N}][^\s@]*(?:[/_%=]|\.\p{L}{2,}\W*$)/u;

/** Whether an address goes on in the next line, although nothing like a hyphen shows it. */
function isAddressSplit(last: string, first: string): boolean {
  if (/\.\p{L}{2,}$/u.test(last) && /^\/\p{L}/u.test(first)) return true;
  if (!WEB_ADDRESS.test(last)) return false;
  if (last.endsWith('://')) return STARTS_WORD.test(first);
  if (last.endsWith(':')) return /^(?:\/\/|\d)/.test(first);
  return /[._=&?#%@+~]$/.test(last) ? /^[\p{Ll}\p{N}]/u.test(first) : /[\p{L}\p{N}]$/u.test(last) && ADDRESS_REST.test(first);
}

/** Whether the second line goes on without a space between the two. */
export function isTight(line: string, nextLine: string): boolean {
  const [last, first] = [/\S+(?=\s*$)/.exec(line)?.[0], /\S+/.exec(nextLine)?.[0]];
  if (!last || !first) return false;
  const [before, after] = [ENDS_IDEOGRAPHIC.test(last), STARTS_IDEOGRAPHIC.test(first)];
  if (before && after) return true;
  if (before || after) return !(/[A-Za-z\d]/.test(before ? first.charAt(0) : last.slice(-1)) && SPACED_MIX.test(`${line}\n${nextLine}`));
  if (HYPHENATED.test(last) && STARTS_WORD.test(first)) return !SUSPENDED.test(first);
  // Some files have a space at the end of every line. After anything else it may be meant.
  if (/\s$/.test(line)) return false;
  if (ENDS_PHRASAL.test(last) && STARTS_PHRASAL.test(first)) return true;
  if (ENDS_JOINED.test(last) && STARTS_WORD.test(first)) return !(WEB_ADDRESS.test(last) && SMALL_WORD.test(first));
  return isAddressSplit(last, first);
}

// --- Hyphens --------------------------------------------------------------------------

// A word can be divided only because its line ended ("recom-mendation"), or have a hyphen of its
// own ("cost-saving"). Mostly the page shows which: it has the word within another line, or words
// that are made alike.

export interface WrittenLine {
  text: string;
  /** The next line goes on without a space. */
  isTight: boolean;
}

const WORD = String.raw`[\p{L}\p{M}\p{N}'’]+(?:-[\p{L}\p{M}\p{N}'’]+)*`;
const WORDS = new RegExp(WORD, 'gu');
const LAST_WORD = new RegExp(`(${WORD})-$`, 'u');
const FIRST_WORD = new RegExp(`^${WORD}`, 'u');
/** Web addresses, names of files and the like. */
const ADDRESS = /:\/\/|^\W*www\.|[@#=_\\]|\.\p{L}{2,}(?:\/|\W*$)/u;

/** Small words in the middle of "state-of-the-art" and "English-to-German". */
const LINK = /^(?:of|to|the|and|or|in|on|by|for|a|an|as|at|de|la|le|du|et|und)$/;
/** Ends of words, and words that are written as one. */
const DIVIDED =
  /-(?:al|an|ar|cy|ed|en|er|es|fy|ic|ly|ny|ry|ty|th|ers|est|ings?|ness|ments?|able|ible|ally|ably|ial|ian|ages?|ance|ence|ary|ery|ory|ity|ify|ism|ists?|istic|i[sz]e[ds]?|ful|less|dom|ship|hood|some|fold|teen|teenth|tions?|sions?|tive|tures?|ous|wards?|self|selves|where|times|thing|body)$|^(?:high|half|free)-ways?$|^(?:high|low)-l(?:ight|and)|^short-(?:cut|fall|coming)|^multi-(?:pl|tud)|^semi-nar|^anti-(?:cip|qu)/;
/** Words that are mostly written with a hyphen. */
const OWN =
  /^(?:self|well|non|cross|anti|semi|multi|high|low|long|short|half|full|real|open|mid|two|three|four|five|six|first|second|third)-|^so-called$|\p{L}{4}-(?:aided|approved|assisted|associated|aware|based|class|compatible|controlled|defined|dependent|dimensional|driven|effective|efficient|enabled|following|free|friendly|generated|independent|intensive|known|layer|level|like|looking|making|only|oriented|party|performance|quality|related|resolution|saving|scale|sensitive|shaped|sized|specific|speed|supervised|term|trained|tuned|tuning|up)$/u;

const plain = (text: string): string => text.normalize('NFKC').replace(/[\u2010\u2011]/g, '-').trim();

/** What a page shows about its words. */
class PageWords {
  /** Words and parts of words, without hyphens. */
  private readonly whole = new Set<string>();
  /** Neighbours with a hyphen between them. */
  private readonly pairs = new Set<string>();
  private readonly before = new Set<string>();
  private readonly after = new Set<string>();

  constructor(paragraphs: readonly (readonly WrittenLine[])[]) {
    for (const lines of paragraphs) {
      lines.forEach(({ text, isTight }, i) => {
        const words = plain(text).replaceAll('\u00ad', '').toLowerCase().match(WORDS) ?? [];
        // Parts of divided words are no words.
        for (const word of words.slice(lines[i - 1]?.isTight ? 1 : 0, isTight ? -1 : undefined)) this.add(word.split('-'));
      });
    }
  }

  private add(parts: string[]): void {
    parts.forEach((part, i) => {
      this.whole.add(part);
      const next = parts[i + 1];
      if (next === undefined) return;
      this.pairs.add(`${part}-${next}`);
      this.before.add(part);
      this.after.add(next);
    });
  }

  /** Whether the word is written without a hyphen; undefined when it is on the page in both ways, or not at all. */
  isWhole(a: string, b: string): boolean | undefined {
    const isWhole = this.whole.has(a + b);
    return isWhole === this.pairs.has(`${a}-${b}`) ? undefined : isWhole;
  }

  /** Other forms of a word: "implementation" shows that "imple-mented" is one. */
  hasFormOf(a: string, b: string): boolean {
    const length = b.length > 3 ? 2 : 3;
    const [start, end] = [a + b.slice(0, length), a.slice(-length) + b];
    return [...this.whole].some((word) => word.startsWith(start) || (b.length > 2 && word.endsWith(end)));
  }

  /** Others with the same part and a hyphen: "task-shifting" next to "task-sharing". */
  hasPairLike(a: string, b: string): boolean {
    return (a.length > 3 && this.before.has(a)) || (b.length > 2 && this.after.has(b));
  }
}

/** `unless common`: a hyphen of its own, unless the page divides many words. */
type Verdict = boolean | 'unless common';

function judge(line: string, nextLine: string, page: PageWords): Verdict {
  const [first, next] = [/\S+$/.exec(plain(line))?.[0] ?? '', /^\S+/.exec(plain(nextLine))?.[0] ?? ''];
  if (first.endsWith('\u00ad')) return true;
  if (ADDRESS.test(first) || ADDRESS.test(next)) return false;
  const [before, after] = [LAST_WORD.exec(first)?.[1]?.toLowerCase().split('-'), FIRST_WORD.exec(next)?.[0].toLowerCase().split('-')];
  const [a, b] = [before?.at(-1), after?.[0]];
  if (!before || !after || !a || !b || a.length < 2 || b.length < 2 || /\p{N}/u.test(a + b)) return false;
  const isWhole = page.isWhole(a, b);
  if (isWhole !== undefined) return isWhole;
  // A word goes on in small letters, or in capitals when it began in them: not "FDA-approved".
  if (!(/\p{Lu}{2}-$/u.test(first) ? /^\p{Lu}{2}/u : /^\p{Ll}/u).test(next)) return false;
  if (before.length + after.length > 2 && (LINK.test(a) || LINK.test(b))) return false;
  const pair = `${a}-${b}`;
  if (DIVIDED.test(pair) || page.hasFormOf(a, b)) return true;
  if (OWN.test(pair) || page.hasPairLike(a, b)) return false;
  // Few words are as short as the first part of a divided one, or end like it.
  return a.length < 4 || /[aiou]$/.test(a) || 'unless common';
}

/** For every line of these paragraphs, all of one page: whether it ends with a hyphen that only divides a word. */
export function findDividers(paragraphs: readonly (readonly WrittenLine[])[]): boolean[][] {
  const page = new PageWords(paragraphs);
  const found = paragraphs.map((lines) => lines.map(({ text, isTight }, i) => isTight && judge(text, lines[i + 1]!.text, page)));
  // Where nothing else tells, it counts whether the page divides words at all.
  const count = found.flat().filter((divides) => divides !== false).length;
  const lines = paragraphs.reduce((sum, { length }) => sum + length - 1, 0);
  const isCommon = count > 2 || count > 0.07 * lines;
  return found.map((lines) => lines.map((verdict) => (verdict === 'unless common' ? isCommon : verdict)));
}
