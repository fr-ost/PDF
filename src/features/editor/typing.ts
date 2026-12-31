/**
 * Text as a list of characters that each know their style and, if they were
 * already in the document, which character they are. Typing happens in a text
 * field of the browser; this turns what the field contains into changes of
 * single characters. Offsets count the units of the field's text.
 */
import type { EditedChar, StyleInfo } from '../../pdf/text/model';
import { SOFT_HYPHEN } from '../../pdf/text/reflow';

export interface StyledText {
  chars: EditedChar[];
  /** The block's own styles, followed by new ones. */
  styles: StyleInfo[];
}

/** Soft hyphens say where a word may be divided. Nobody has to know about them. */
export const sizeOf = (char: EditedChar): number => (char.text === SOFT_HYPHEN ? 0 : char.text.length);

export const plainText = (chars: readonly EditedChar[]): string => chars.map((char) => (char.text === SOFT_HYPHEN ? '' : char.text)).join('');
export const lengthOf = (chars: readonly EditedChar[]): number => chars.reduce((sum, char) => sum + sizeOf(char), 0);

/** The characters that a range of the text touches: from, up to but not including `to`. */
export function spanOf(chars: readonly EditedChar[], from: number, to: number): [number, number] {
  let [first, last] = [-1, -1];
  let offset = 0;
  chars.forEach((char, i) => {
    const end = offset + sizeOf(char);
    if (end > from && offset < to) {
      if (first < 0) first = i;
      last = i + 1;
    }
    offset = end;
  });
  return first < 0 ? [0, 0] : [first, last];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Characters of a text as someone would count them. */
function lettersOf(text: string): string[] {
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\r\n?|\u2028|\u2029/g, '\n').replace(/\t/g, '    ').replace(/[\u0000-\u0009\u000b-\u001f\u007f\ufeff]/g, '');
  return Array.from(graphemes.segment(plain), ({ segment }) => segment);
}

/** Replaces a range of the text. Characters that are only partly in the range are divided. */
export function replaceText(text: StyledText, from: number, to: number, inserted: string, style?: number): StyledText {
  const [before, after]: [EditedChar[], EditedChar[]] = [[], []];
  let offset = 0;
  let replaced: number | undefined;
  for (const char of text.chars) {
    const size = sizeOf(char);
    const [start, end] = [offset, offset + size];
    offset = end;
    if (end <= from && !(size === 0 && start === from && to > from)) before.push(char);
    else if (start >= to) after.push(char);
    else {
      if (size > 0) replaced ??= char.style;
      if (start < from) before.push(...parts(char, 0, from - start));
      if (end > to) after.push(...parts(char, to - start, size));
    }
  }
  const letters = lettersOf(inserted);
  const own = style ?? (to > from ? replaced : undefined) ?? styleForTyping(text, from);
  const chars = [...before, ...letters.map((letter): EditedChar => ({ text: letter, style: own })), ...after];
  // An empty text goes on in the style it had.
  if (chars.length === 0 && own > 0) return { chars, styles: [text.styles[own]!, ...text.styles.slice(1)] };
  return { ...text, chars };
}

const parts = (char: EditedChar, from: number, to: number): EditedChar[] => [...char.text.slice(from, to)].map((text) => ({ text, style: char.style }));

/** Applies what someone did in the text field: `next` is its new text, and `caret` where the caret is after that. */
export function typeInto(text: StyledText, next: string, caret: number, style?: number): { text: StyledText; caret: number } {
  const old = plainText(text.chars);
  // What is behind the caret was not touched, so of several equal letters the one before the caret is new.
  let tail = 0;
  while (tail < next.length - caret && tail < old.length && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  let head = 0;
  while (head < Math.min(old.length, next.length) - tail && old[head] === next[head]) head++;
  // Two different characters can begin or end with the same unit.
  if (isHigh(next, head - 1) || isHigh(old, head - 1)) head--;
  if (isLow(next, next.length - tail) || isLow(old, old.length - tail)) tail--;
  const inserted = next.slice(head, next.length - tail);
  const result = replaceText(text, head, old.length - tail, inserted, style);
  // Line ends and tabs change their length.
  return { text: result, caret: Math.max(0, caret + lengthOf(result.chars) - next.length) };
}

const isHigh = (text: string, i: number): boolean => /[\ud800-\udbff]/.test(text[i] ?? '');
const isLow = (text: string, i: number): boolean => /[\udc00-\udfff]/.test(text[i] ?? '');

/** Style of what is typed at an offset: that of the character before it on the same line. */
export function styleForTyping({ chars }: StyledText, offset: number): number {
  let position = 0;
  let before: EditedChar | undefined;
  let after: EditedChar | undefined;
  for (const char of chars) {
    const size = sizeOf(char);
    if (size === 0) continue;
    if (position < offset) before = char;
    else {
      after = char;
      break;
    }
    position += size;
  }
  return (before && before.text !== '\n' ? before : (after ?? before))?.style ?? 0;
}

/** The styles of a selection, or the one that typing would continue in. */
export function stylesIn(text: StyledText, from: number, to: number): number[] {
  if (from === to) return [styleForTyping(text, from)];
  const [first, last] = spanOf(text.chars, from, to);
  const styles = text.chars.slice(first, last).filter((char) => char.text !== '\n').map((char) => char.style);
  return styles.length ? [...new Set(styles)] : [styleForTyping(text, from)];
}

/** Index of a style in a list that contains it, if necessary at its end. */
function indexOfStyle(styles: StyleInfo[], from: number, patch: Partial<StyleInfo>): number {
  const base = styles[from]!.base ?? from;
  const wanted = clean({ ...styles[from]!, ...patch, base });
  const found = styles.findIndex((style, i) => (style.base ?? i) === base && isSame(style, wanted));
  return found >= 0 ? found : styles.push(wanted) - 1;
}

const clean = (style: StyleInfo): StyleInfo => Object.fromEntries(Object.entries(style).filter(([, value]) => value !== undefined && value !== false)) as unknown as StyleInfo;

function isSame(a: StyleInfo, b: StyleInfo): boolean {
  const text = ({ base: _base, ...style }: StyleInfo): string => JSON.stringify(Object.entries(clean(style)).sort(([x], [y]) => (x < y ? -1 : 1)));
  return text(a) === text(b);
}

/** Gives a part of the text another look. */
export function restyle(text: StyledText, from: number, to: number, patch: (style: StyleInfo) => Partial<StyleInfo>): StyledText {
  const styles = [...text.styles];
  const [first, last] = spanOf(text.chars, from, to);
  const changed = new Map<number, number>();
  const chars = text.chars.map((char, i) => {
    if (i < first || i >= last) return char;
    let style = changed.get(char.style);
    if (style === undefined) changed.set(char.style, (style = indexOfStyle(styles, char.style, patch(styles[char.style]!))));
    return style === char.style ? char : { ...char, style };
  });
  return { chars, styles };
}

/** A style for what is typed next. */
export function styleWith(text: StyledText, from: number, patch: (style: StyleInfo) => Partial<StyleInfo>): { text: StyledText; style: number } {
  const styles = [...text.styles];
  const style = indexOfStyle(styles, from, patch(styles[from]!));
  return { text: { ...text, styles }, style };
}
