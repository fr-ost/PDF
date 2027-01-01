/**
 * Lays edited text out again. The editor shows this layout while someone is
 * typing and the engine writes the same one into the file, so both always agree.
 *
 * What did not change stays where it is, to the last fraction of a point: lines
 * break where they broke before unless a word no longer fits or now does, and
 * neighbouring letters keep their distance.
 */
import type { Box } from '../engines/geometry';
import type { Align, BlockEdit, BlockInfo, LineEnd, StyleInfo } from './model';
import { breaksBetween, endsOfWords, spreadsBetween } from './wordBreaks';

/** Width of a text in ems when it is set in the given font, or undefined if no font has all of its letters. */
export type Measure = (font: string, text: string) => number | undefined;
/** Assumed for letters that no font has. */
export const UNKNOWN_WIDTH = 0.5;

export interface PlacedLine {
  /** The line's characters: from, up to but not including `to`. */
  from: number;
  to: number;
  t: number;
  /** Extent of the visible text. */
  s0: number;
  s1: number;
  end: LineEnd;
}

export interface Placement {
  /** Start and width of every character. */
  s: number[];
  width: number[];
  lines: PlacedLine[];
}

const SPACE = /^\s+$/;
const isSpace = (text: string): boolean => SPACE.test(text);
export const SOFT_HYPHEN = '\u00ad';
const LIST_MARK = /^\s*(?:[•◦▪▫■□●○‣⁃∙·\uf0b7\uf0a7]|[–—*-]\s|\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]\s)/;

export function reflow(block: BlockInfo, edit: BlockEdit, measure: Measure, page: Box): Placement {
  return new Reflow(block, edit, measure, page).run();
}

class Reflow {
  private readonly count: number;
  private readonly align: Align;
  private left: number;
  private right: number;
  /** Whether the text is still set in the column it was set in. */
  private readonly sameColumn: boolean;
  /** Whether lines are drawn the way they were: same alignment, same column. */
  private readonly sameSetting: boolean;
  private readonly width: number[];
  /** Distance to the next character when nothing is stretched. */
  private readonly advance: number[];
  /** Whether the character is the original one in its original style. */
  private readonly kept: boolean[];
  /** The line each original character was on, and whether spaces of that line were stretched. */
  private readonly lineOf: number[] = [];
  private readonly baseSize: number;
  /** Where words end that have no space behind them. */
  private readonly wordEnds: ReadonlySet<number>;
  private readonly s: number[];
  private readonly lines: PlacedLine[] = [];

  constructor(
    private readonly block: BlockInfo,
    private readonly edit: BlockEdit,
    private readonly measure: Measure,
    page: Box,
  ) {
    const { chars } = edit;
    this.count = chars.length;
    this.align = edit.align ?? block.align;
    const bounds = block.open ? openColumn(block, page) : block;
    this.left = edit.left ?? bounds.left;
    this.right = edit.right ?? bounds.right;
    this.sameColumn = edit.left === undefined && edit.right === undefined;
    this.sameSetting = this.sameColumn && this.align === block.align;
    block.lines.forEach((line, i) => {
      for (let k = line.from; k < line.to; k++) this.lineOf[k] = i;
    });
    this.baseSize = mainSize(block);
    this.wordEnds = endsOfWords(chars.map(({ text }) => text));
    this.kept = chars.map((char) => char.from !== undefined && block.chars[char.from]!.style === char.style && block.chars[char.from]!.text === char.text);
    this.width = chars.map((_, i) => this.naturalWidth(i));
    this.advance = chars.map((_, i) => this.naturalAdvance(i));
    this.s = new Array<number>(this.count).fill(0);
    if (block.box && block.open && this.sameColumn) this.hug();
  }

  /** A box that grows with its text is as wide as the longest line. It stays at the side where its lines were aligned. */
  private hug(): void {
    const { align, left, right } = this.block;
    let [widest, start] = [0, 0];
    for (let i = 0; i <= this.count; i++) {
      if (i < this.count && this.edit.chars[i]!.text !== '\n') continue;
      widest = Math.max(widest, this.extent(start, i).natural);
      start = i + 1;
    }
    const width = Math.min(widest, this.right - this.left);
    const share = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;
    this.left = left + share * (right - left - width);
    this.right = this.left + width;
  }

  run(): Placement {
    let start = 0;
    let isFirst = true;
    do {
      const end = this.lineEnd(start, isFirst);
      this.place(start, end, isFirst);
      isFirst = end > start && this.edit.chars[end - 1]!.text === '\n';
      start = end;
    } while (start < this.count || isFirst);
    return { s: this.s, width: this.width, lines: this.lines };
  }

  // --- Widths -----------------------------------------------------------------------

  private style(i: number): StyleInfo {
    return this.edit.styles[this.edit.chars[i]!.style]!;
  }

  private naturalWidth(i: number): number {
    const { text, from } = this.edit.chars[i]!;
    if (text === '\n' || text === SOFT_HYPHEN) return 0;
    const { font, size, stretch } = this.style(i);
    if (isSpace(text)) {
      const own = this.kept[i] && this.stretched(from!) === undefined ? this.block.chars[from! + 1] : undefined;
      if (own && this.lineOf[from! + 1] === this.lineOf[from!]) return own.s - this.block.chars[from!]!.s;
      const { font: main } = this.block.styles[0]!;
      return (font === main || this.kept[i] ? this.block.space : (this.measure(font, ' ') ?? UNKNOWN_WIDTH)) * size;
    }
    const own = from === undefined ? undefined : this.block.chars[from]!;
    const before = own && this.block.styles[own.style]!;
    const width = before?.font === font && own!.text === text ? undefined : this.measure(font, text);
    // The same glyphs are drawn again in the same font, and also when no other font has the letter.
    if (width === undefined && own?.text === text) return own.width * (size / before!.size) * (stretch / before!.stretch);
    return (width ?? UNKNOWN_WIDTH * [...text].length) * size * stretch;
  }

  /** The original line of a character, if the spaces of that line were stretched to fill it. */
  private stretched(original: number): number | undefined {
    const line = this.lineOf[original]!;
    return this.block.align === 'justify' && this.block.lines[line]!.end !== 'break' ? line : undefined;
  }

  private naturalAdvance(i: number): number {
    const char = this.edit.chars[i]!;
    const next = this.edit.chars[i + 1];
    if (isSpace(char.text) || char.text === SOFT_HYPHEN) return this.width[i]!;
    if (this.kept[i] && next && this.kept[i + 1] && next.from === char.from! + 1 && this.lineOf[next.from] === this.lineOf[char.from!] && next.text !== SOFT_HYPHEN) {
      return this.block.chars[next.from]!.s - this.block.chars[char.from!]!.s;
    }
    return this.width[i]! + this.style(i).spacing;
  }

  private hyphenWidth(i: number): number {
    const { from } = this.edit.chars[i]!;
    const { font, size, stretch } = this.style(i);
    return this.kept[i] ? this.block.chars[from!]!.width : (this.measure(font, '-') ?? UNKNOWN_WIDTH) * size * stretch;
  }

  // --- Line breaks ------------------------------------------------------------------

  /** Whether the original text had a line break after this character, and the text around it is still there. */
  private wasBreak(i: number): boolean {
    const from = this.edit.chars[i]!.from;
    const next = this.edit.chars[i + 1]?.from;
    return from !== undefined && next === from + 1 && this.lineOf[from] !== this.lineOf[next];
  }

  private canBreak(i: number): boolean {
    const { text } = this.edit.chars[i]!;
    const next = this.edit.chars[i + 1]?.text;
    if (next === undefined || isSpace(next)) return false;
    if (isSpace(text)) return text !== '\u00a0' || this.wasBreak(i);
    if (text === SOFT_HYPHEN || this.wasBreak(i)) return true;
    if (/[-\u2010\u2013\u2014]$/.test(text)) return i > 0 && /[\p{L}\p{N}]$/u.test(this.edit.chars[i - 1]!.text) && /^\p{L}/u.test(next);
    return breaksBetween(text, next) || this.wordEnds.has(i);
  }

  /** End of the text up to and including character `i`, without spaces at the end. */
  private extent(start: number, end: number): { natural: number; spaces: number } {
    let last = end - 1;
    while (last >= start && isSpace(this.edit.chars[last]!.text)) last--;
    let natural = 0;
    let spaces = 0;
    for (let i = start; i < last; i++) {
      natural += this.advance[i]!;
      if (isSpace(this.edit.chars[i]!.text)) spaces += this.width[i]!;
    }
    if (last >= start) natural += this.edit.chars[last]!.text === SOFT_HYPHEN ? this.hyphenWidth(last) : this.width[last]!;
    return { natural, spaces };
  }

  private lineEnd(start: number, isFirst: boolean): number {
    const { chars } = this.edit;
    let stop = start;
    while (stop < this.count && chars[stop]!.text !== '\n') stop++;
    let room = this.room(start, isFirst);
    const tolerance = 0.02 * this.baseSize;
    const paragraphEnd = stop < this.count ? stop + 1 : stop;

    let original = start;
    while (original < stop && !this.wasBreak(original)) original++;
    if (this.sameColumn && original < stop) {
      const { natural, spaces } = this.extent(start, original + 1);
      const squeeze = this.align === 'justify' ? 0.25 * spaces : 0;
      if (natural - squeeze <= room + tolerance) {
        const line = this.block.lines[this.lineOf[chars[original]!.from!]!]!;
        if (this.endedEarly(line)) room = Math.min(room, Math.max(natural, line.s1 - line.s0));
        if (!this.pullsUp(start, original, room + tolerance)) return original + 1;
      }
    }

    let best = -1;
    for (let i = start; i < stop; i++) {
      if (!this.canBreak(i)) continue;
      if (this.extent(start, i + 1).natural > room + tolerance) break;
      best = i + 1;
    }
    if (this.extent(start, stop).natural <= room + tolerance) return paragraphEnd;
    if (best > 0) return best;
    // Not even the first word fits: break it.
    let width = this.advance[start] ?? 0;
    let i = start + 1;
    for (; i < stop && width + this.width[i]! <= room + tolerance; i++) width += this.advance[i]!;
    return i >= stop ? paragraphEnd : i;
  }

  /** Whether the first word of the next line now fits at the end of this one, and did not before. */
  private pullsUp(start: number, last: number, room: number): boolean {
    const { chars } = this.edit;
    let end = last + 2;
    while (end < this.count && chars[end - 1]!.text !== '\n' && !this.canBreak(end - 1)) end++;
    // A line that does not start where an original one did has changed as well.
    const first = chars[start]?.from;
    let isChanged = first === undefined || this.block.lines[this.lineOf[first]!]!.from !== first;
    for (let i = start; i < end; i++) if (!this.kept[i] || (i > start && chars[i]!.from !== chars[i - 1]!.from! + 1)) isChanged = true;
    return isChanged && this.extent(start, end).natural <= room;
  }

  /** Whether the next word would have fitted on an original line: then that line is as long as its author wanted it. */
  private endedEarly(line: BlockInfo['lines'][number]): boolean {
    const { chars, lines, space, styles } = this.block;
    const next = lines[lines.indexOf(line) + 1];
    if (!next) return false;
    let word = next.from;
    while (word + 1 < next.to && !isSpace(chars[word + 1]!.text)) word++;
    const gap = line.end === 'hyphen' ? 0 : space * styles[chars[next.from]!.style]!.size;
    return line.s1 + gap + chars[word]!.s + chars[word]!.width - next.s0 <= this.right - 0.02 * this.baseSize;
  }

  // --- Placement --------------------------------------------------------------------

  /** Where a line starts when the text is aligned on the left. */
  private lineStart(start: number, isFirst: boolean): number {
    const { lines } = this.block;
    const first = lines[0]!.s0;
    const shift = this.edit.left === undefined ? 0 : this.edit.left - this.block.left;
    if (this.block.box) {
      const from = this.edit.chars[start]?.from;
      const own = from === undefined ? undefined : lines[this.lineOf[from]!]!;
      return (own && own.from === from ? own.s0 : this.lines.length ? this.block.left : first) + shift;
    }
    const rest = lines.length > 1 ? median(lines.slice(1).map((line) => line.s0)) : this.hanging();
    if (this.lines.length === 0) return first + shift;
    if (isFirst) {
      // A new paragraph is indented like the first one. After a list item, only another item starts at the mark.
      const isItem = first < rest - 0.1 * this.baseSize;
      return (isItem && !LIST_MARK.test(this.textFrom(start)) ? rest : first) + shift;
    }
    const own = lines[this.lines.length]?.s0;
    return (own !== undefined && Math.abs(own - rest) < 0.5 * this.baseSize ? own : rest) + shift;
  }

  /** The text of a single list item continues below its text, not below its mark. */
  private hanging(): number {
    const { chars, lines } = this.block;
    const text = chars.map((c) => c.text).join('');
    if (this.align !== 'left' && this.align !== 'justify') return lines[0]!.s0;
    if (!LIST_MARK.test(`${text} `)) return lines[0]!.s0;
    const gap = chars.findIndex((c, i) => i > 0 && isSpace(c.text));
    return (gap < 0 ? undefined : chars.slice(gap).find((c) => !isSpace(c.text))?.s) ?? lines[0]!.s0;
  }

  private textFrom(start: number): string {
    return this.edit.chars.slice(start, start + 8).map((c) => c.text).join('');
  }

  /** Width that a line may fill. */
  private room(start: number, isFirst: boolean): number {
    if (this.align === 'center' || this.align === 'right') return this.right - this.left;
    return this.right - this.lineStart(start, isFirst);
  }

  /** The original line that these characters still are, all of them and nothing else. */
  private sameLine(start: number, end: number): number | undefined {
    const { chars } = this.edit;
    const from = chars[start]?.from;
    if (from === undefined || !this.sameSetting) return undefined;
    const index = this.lineOf[from]!;
    const line = this.block.lines[index]!;
    const length = chars[end - 1]!.text === '\n' ? end - start - 1 : end - start;
    const ownEnd = this.block.chars[line.to - 1]!.text === '\n' ? line.to - 1 : line.to;
    if (line.from !== from || ownEnd - line.from !== length) return undefined;
    for (let i = 0; i < length; i++) if (!this.kept[start + i] || chars[start + i]!.from !== from + i) return undefined;
    const isLast = end >= this.count || chars[end - 1]!.text === '\n';
    if (this.align === 'justify' && isLast !== (line.end === 'break')) return undefined;
    // An indented first line keeps its indent only as a first line.
    if ((this.align === 'left' || this.align === 'justify') && Math.abs(line.s0 - this.lineStart(start, this.lines.length === 0 || chars[start - 1]!.text === '\n')) > 0.5 * this.baseSize) return undefined;
    return index;
  }

  private place(start: number, end: number, isFirst: boolean): void {
    const { chars } = this.edit;
    const t = this.baseline(start, end);
    const isLast = end >= this.count || chars[end - 1]!.text === '\n';
    const same = this.sameLine(start, end);
    if (same !== undefined) {
      const line = this.block.lines[same]!;
      for (let i = start; i < end; i++) {
        const original = chars[i]!.from === undefined ? undefined : this.block.chars[chars[i]!.from!]!;
        this.s[i] = original?.s ?? line.s1;
        this.width[i] = original?.width ?? 0;
      }
      this.stretchSpaces(start, end);
      this.lines.push({ from: start, to: end, t, s0: line.s0, s1: line.s1, end: isLast ? 'break' : line.end });
      return;
    }

    let last = end - 1;
    while (last >= start && isSpace(chars[last]!.text)) last--;
    const isDivided = last >= start && chars[last]!.text === SOFT_HYPHEN && !isLast;
    if (isDivided) this.width[last] = this.hyphenWidth(last);
    const { natural } = last >= start ? this.extent(start, isDivided ? end : last + 1) : { natural: 0 };
    let s = this.lineStart(start, isFirst);
    if (this.align === 'center') s = (this.left + this.right - natural) / 2;
    if (this.align === 'right') s = this.right - natural;
    const isGap = (i: number): boolean => i < last && (isSpace(chars[i]!.text) || spreadsBetween(chars[i]!.text, chars[i + 1]!.text));
    let gaps = 0;
    for (let i = start; i < last; i++) if (isGap(i)) gaps++;
    const extra = this.align === 'justify' && !isLast && gaps > 0 ? (this.right - s - natural) / gaps : 0;
    const s0 = s;
    let s1 = s;
    for (let i = start; i < end; i++) {
      this.s[i] = s;
      const isStretched = i <= last && isSpace(chars[i]!.text);
      if (isStretched) this.width[i] = this.width[i]! + extra;
      if (i > last) this.width[i] = chars[i]!.text === '\n' ? 0 : this.width[i]!;
      s += isStretched || i === last ? this.width[i]! : this.advance[i]! + (isGap(i) ? extra : 0);
      if (i === last) s1 = s;
    }
    const wrapsInWord = last >= start && last === end - 1 && !isLast;
    this.lines.push({ from: start, to: end, t, s0, s1, end: isLast ? 'break' : wrapsInWord ? 'hyphen' : 'wrap' });
  }

  /** A space reaches to the next letter, however wide its own glyph is. */
  private stretchSpaces(start: number, end: number): void {
    for (let i = start; i + 1 < end; i++) if (isSpace(this.edit.chars[i]!.text)) this.width[i] = this.s[i + 1]! - this.s[i]!;
  }

  private baseline(start: number, end: number): number {
    const { lines, leading } = this.block;
    const n = this.lines.length;
    if (n === 0) return lines[0]!.t;
    const gap = n < lines.length ? lines[n - 1]!.t - lines[n]!.t : leading;
    const before = n < lines.length ? this.originalSize(n) : this.baseSize;
    return this.lines[n - 1]!.t - (gap * this.lineSize(start, end)) / before;
  }

  private originalSize(n: number): number {
    const line = this.block.lines[n]!;
    let size = 0;
    for (let i = line.from; i < line.to; i++) size = Math.max(size, this.block.styles[this.block.chars[i]!.style]!.size);
    return size || this.baseSize;
  }

  /** Size of the biggest letters of a line, which decides how far it is below the one above. */
  private lineSize(start: number, end: number): number {
    let size = 0;
    for (let i = start; i < end; i++) size = Math.max(size, this.style(i).size);
    return size || (this.count > 0 ? this.style(Math.min(start, this.count) - 1 < 0 ? 0 : Math.min(start, this.count) - 1).size : this.baseSize);
  }
}

/** The size most of a block is set in. */
function mainSize(block: BlockInfo): number {
  const weights = block.styles.map(() => 0);
  for (const char of block.chars) weights[char.style] = weights[char.style]! + char.width;
  return block.styles[weights.indexOf(Math.max(...weights))]?.size ?? 10;
}

/** How far a line can grow that stands on its own: to the edge of the page, keeping a margin. */
function openColumn(block: BlockInfo, page: Box): { left: number; right: number } {
  const { cos, sin, left, right, align } = block;
  const t = block.lines[0]!.t;
  // Where the line's direction leaves the page.
  let [low, high] = [-Infinity, Infinity];
  const clip = (origin: number, direction: number, min: number, max: number): void => {
    if (Math.abs(direction) < 1e-9) return;
    const [a, b] = [(min - origin) / direction, (max - origin) / direction];
    low = Math.max(low, Math.min(a, b));
    high = Math.min(high, Math.max(a, b));
  };
  clip(-t * sin, cos, page[0], page[2]);
  clip(t * cos, sin, page[1], page[3]);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return { left, right };
  const margin = Math.min(50, Math.max(12, align === 'right' ? high - right : left - low));
  const [start, stop] = [Math.min(left, low + margin), Math.max(right, high - margin)];
  if (align === 'right') return { left: start, right };
  if (align === 'center') {
    const middle = (left + right) / 2;
    const half = Math.max((right - left) / 2, Math.min(middle - start, stop - middle));
    return { left: middle - half, right: middle + half };
  }
  return { left, right: stop };
}

function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
}
