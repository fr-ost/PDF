/**
 * Finds the paragraphs of a page. A PDF does not store them, only letters at
 * positions, so a line counts as the continuation of the one above only when
 * it had to wrap there: its first word would not have fitted any more. That
 * keeps tables, addresses and lists apart, whose lines end on purpose.
 */
import type { Box } from '../engines/geometry';
import type { PageContent, Paint, Rule, TextShow } from './content';
import { Frame, isSpace, median, readLines, ruleSpan, type TextChar, type TextLine } from './lines';
import type { Align, LineEnd } from './model';
import type { PdfFont } from './pdfFont';
import { breaksBetween, findDividers, isTight } from './wordBreaks';

export interface StyledChar extends TextChar {
  /** Index into the block's styles. */
  style: number;
}

export interface BlockLine {
  t: number;
  /** Extent of the visible text. */
  s0: number;
  s1: number;
  chars: StyledChar[];
  end: LineEnd;
}

export interface Decoration {
  /** Middle of the line, measured from the baseline (up is positive), and its thickness. */
  offset: number;
  thickness: number;
  css: string;
}

export interface TextStyle {
  /** A string in this style: its state is what new letters are drawn with. */
  show: TextShow;
  font: PdfFont;
  size: number;
  fill: Paint;
  opacity: number;
  /** Height of the letters' baseline above that of the line. */
  rise: number;
  /** Extra space after every letter. */
  spacing: number;
  /** Every letter is drawn again, this far away and like in this string. */
  copies: { ds: number; dt: number; show: TextShow }[];
  /** The letters are made bold by drawing them twice or with an outline. */
  heavy: boolean;
  underline?: Decoration;
  strike?: Decoration;
}

export interface TextBlock {
  /** Stays the same as long as the page's instructions do. */
  id: string;
  frame: Frame;
  vertical: boolean;
  rtl: boolean;
  lines: BlockLine[];
  styles: TextStyle[];
  align: Align;
  /** The column the text is set in. */
  left: number;
  right: number;
  /** Whether other lines, or a box around it, show where that column ends. */
  hasColumn: boolean;
  /** See `BlockInfo`. */
  box?: Box;
  /** Distance between baselines. */
  leading: number;
  /** Position in the drawing order. */
  order: number;
  /** Spaces at the ends of lines that go on without one. They are no part of the text, and go when it changes. */
  fillers?: TextChar[];
}

/** The text blocks of a page in drawing order. */
export function layoutText(content: PageContent, pageBox: Box, shows: readonly TextShow[] = content.shows.filter((show) => !show.hidden)): TextBlock[] {
  // Spaces before the first letter say nothing that its place does not say as well.
  const lines = joinLeadIns(readLines(content, shows).map((line) => ({ ...line, chars: line.chars.slice(line.chars.findIndex((char) => !isSpace(char))) })));
  const groups = new Map<string, TextLine[]>();
  for (const line of lines) {
    const key = `${line.frame.angle}|${line.vertical}`;
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  const parts = [...groups.values()].map((group) => {
    const grid = new LineGrid(group, content.rules);
    return { grid, paragraphs: grid.chains().flatMap((chain) => splitChain(chain, grid)) };
  });
  const dividers = dividersIn(parts.flatMap(({ paragraphs }) => paragraphs));
  const blocks = parts.flatMap(({ grid, paragraphs }) => shareColumns(paragraphs.map((paragraph) => makeBlock(paragraph, grid, pageBox, dividers))));
  return blocks.sort((a, b) => a.order - b.order);
}

/** The lines that end with a hyphen that is only there because a word is divided. */
function dividersIn(paragraphs: Paragraph[]): Set<TextLine> {
  const found = findDividers(paragraphs.map(({ lines, ends }) => lines.map((line, i) => ({ text: textOf(line), isTight: ends[i] === 'hyphen' }))));
  return new Set(paragraphs.flatMap(({ lines }, i) => lines.filter((_, k) => found[i]![k])));
}

/**
 * A heading that starts a paragraph on the same line is often set apart by
 * more than a space. It belongs to the line when the next line runs under both.
 */
function joinLeadIns(lines: TextLine[]): TextLine[] {
  const rows = new Map<string, TextLine[]>();
  for (const line of lines) {
    const key = `${line.frame.angle}|${line.vertical}|${Math.round(line.t)}`;
    const row = rows.get(key);
    if (row) row.push(line);
    else rows.set(key, [line]);
  }
  const joined = new Set<TextLine>();
  for (const row of rows.values()) {
    if (row.length < 2 || row.length > 6) continue;
    row.sort((a, b) => a.s0 - b.s0);
    for (let i = 0; i + 1 < row.length; i++) {
      const [a, b] = [row[i]!, row[i + 1]!];
      const gap = b.s0 - a.s1;
      if (joined.has(a) || Math.abs(a.t - b.t) > 0.06 * a.size || !sameSize(a, b) || gap <= 0 || gap > 2 * a.size || b.s1 - b.s0 < 8 * b.size) continue;
      const under = lines.filter((line) => line.frame === a.frame && line.t < a.t - 0.75 * a.size && line.t > a.t - 1.6 * a.size && overlap(line, { s0: a.s0, s1: b.s1 }) > 0);
      const [below] = under;
      if (under.length !== 1 || !below || !sameSize(below, b) || Math.abs(below.s0 - a.s0) > 0.15 * a.size || below.s1 > b.s1 + 0.15 * a.size || below.s1 < b.s0 + a.size) continue;
      const last = a.chars.at(-1)!;
      if (!isSpace(last)) a.chars.push({ text: ' ', glyphs: [], s: a.s1, t: a.t, width: gap, size: a.size, gap: true });
      a.chars.push(...b.chars);
      a.s1 = b.s1;
      joined.add(b);
    }
  }
  return lines.filter((line) => !joined.has(line));
}

// --- Text boxes -----------------------------------------------------------------------

/** What the file says about a text box. */
export interface BoxFacts {
  /** Where its text can be, on the page. */
  inside: Box;
  /** What someone typed. */
  text: string | undefined;
  align: Align;
}

/** All text of a text box as one block. Undefined if its lines are not simply below each other. */
export function layoutTextBox(content: PageContent, { inside, text, align: wanted }: BoxFacts, pageBox: Box): TextBlock | undefined {
  // What does not fit into the box comes to light as soon as the box grows.
  const rows = rowsOf(readLines(content, content.shows.filter(({ hidden }) => !hidden || hidden === 'clipped')));
  if (!rows?.length) return undefined;
  const { frame } = rows[0]!;
  const grid = new LineGrid(rows, content.rules);
  const ends = (text === undefined ? undefined : typedEnds(rows, text)) ?? seenEnds(rows, grid);
  const corners = [[inside[0], inside[1]], [inside[2], inside[1]], [inside[0], inside[3]], [inside[2], inside[3]]].map(([x, y]) => frame.toLine(x!, y!)[0]);
  const isUpright = Math.abs(frame.cos * frame.sin) < 1e-6;
  const edge = isUpright ? { s0: Math.min(...corners), s1: Math.max(...corners) } : { s0: Math.min(...rows.map((row) => row.s0)), s1: Math.max(...rows.map((row) => row.s1)) };
  const align = alignIn(edge, rows, wanted);
  const column = columnIn(edge, rows, ends, align);
  const block = makeBlock({ lines: rows, ends: rows.map(() => 'break'), align, ...column }, grid, pageBox);
  const lines = block.lines.flatMap((line, i): BlockLine[] => {
    const { end, blanks } = ends[i]!;
    const next = block.lines[i + 1];
    const s = align === 'center' ? (column.left + column.right) / 2 : align === 'right' ? column.right : column.left;
    return [{ ...line, end }, ...Array.from({ length: next ? blanks : 0 }, (_, k): BlockLine => ({ t: line.t + ((next!.t - line.t) * (k + 1)) / (blanks + 1), s0: s, s1: s, chars: [], end: 'break' }))];
  });
  const [width, height] = [inside[2] - inside[0], inside[3] - inside[1]];
  const isFramed = content.paths.some(({ isPainted, box }) => isPainted && box[2] - box[0] > 0.6 * width && box[3] - box[1] > 0.6 * height);
  const size = Math.max(...rows.map((row) => row.size));
  const isSnug = edge.s1 - edge.s0 < Math.max(...rows.map((row) => row.s1)) - Math.min(...rows.map((row) => row.s0)) + 1.5 * size;
  const isOpen = ends.every(({ end }) => end === 'break') && !isFramed && isSnug;
  const gaps = lines.slice(1).map((line, i) => lines[i]!.t - line.t);
  return { ...block, lines, align, ...(isOpen ? { hasColumn: false } : { ...column, hasColumn: true }), leading: gaps.length ? median(gaps) : block.leading, box: inside };
}

/** The lines from top to bottom, each with all that stands on it. */
function rowsOf(lines: TextLine[]): TextLine[] | undefined {
  const sorted = [...lines].sort((a, b) => b.t - a.t || a.s0 - b.s0);
  const rows: TextLine[] = [];
  for (const line of sorted) {
    const row = rows.at(-1);
    if (row && (row.frame.angle !== line.frame.angle || row.vertical !== line.vertical || row.rtl !== line.rtl)) return undefined;
    // Spaces at the beginning of a line were typed there.
    const start = line.chars[0]!.s;
    const em = Math.min(row?.size ?? 0, line.size);
    if (!row || row.t - line.t > 0.5 * em) rows.push({ ...line, chars: [...line.chars], s0: start });
    else if (row.t - line.t < 0.06 * em && start >= row.s1 - 0.1 * em) {
      const last = row.chars.at(-1)!;
      if (!isSpace(last) && !isSpace(line.chars[0]!)) row.chars.push({ text: ' ', glyphs: [], s: row.s1, t: row.t, width: start - row.s1, size: last.size, gap: true });
      row.chars.push(...line.chars);
      row.s1 = line.s1;
    } else return undefined;
  }
  return rows;
}

/** How a line of a text box ends, and how many empty ones come after it. */
interface TypedEnd {
  end: LineEnd;
  blanks: number;
}

/** Finds the end of each line in what someone typed. Undefined if the lines say something else. */
function typedEnds(rows: readonly TextLine[], text: string): TypedEnd[] | undefined {
  const typed = text.replace(/\r\n?/g, '\n').trimEnd();
  let at = /^\s*/.exec(typed)![0].length;
  const ends: TypedEnd[] = [];
  for (const row of rows) {
    for (const { text: letters } of row.chars) {
      for (const letter of letters) {
        if (/\s/.test(letter)) continue;
        at += /^[^\S\n]*/.exec(typed.slice(at, at + 200))![0].length;
        const own = String.fromCodePoint(typed.codePointAt(at) ?? 0);
        if (letter !== '\ufffd' && letter !== own) return undefined;
        at += own.length;
      }
    }
    const between = /^\s*/.exec(typed.slice(at))![0];
    at += between.length;
    const count = between.split('\n').length - 1;
    ends.push({ end: count || at >= typed.length ? 'break' : between ? 'wrap' : 'hyphen', blanks: Math.max(0, count - 1) });
  }
  return at >= typed.length ? ends : undefined;
}

/** The same, judged by what can be seen. */
function seenEnds(rows: TextLine[], grid: LineGrid): TypedEnd[] {
  const gaps = rows.slice(1).map((row, i) => rows[i]!.t - row.t);
  const usual = Math.min(...gaps, 1.5 * rows[0]!.size);
  let start = 0;
  return rows.map((_, i) => {
    const end = i < gaps.length ? continuation(rows, i, gaps, rows.slice(start, i + 1), grid) : undefined;
    if (!end) start = i + 1;
    return { end: end === 'wrap' ? end : 'break', blanks: end || i >= gaps.length ? 0 : Math.max(0, Math.round(gaps[i]! / usual) - 1) };
  });
}

/** How lines are aligned in a box. What the file says counts if it can be true. */
function alignIn(edge: { s0: number; s1: number }, rows: TextLine[], wanted: Align): Align {
  const em = rows[0]!.size;
  const widths = rows.map((row) => row.s1 - row.s0);
  if (Math.max(...widths) - Math.min(...widths) > 0.5 * em) return measure(rows).align;
  const [before, after] = [Math.min(...rows.map((row) => row.s0)) - edge.s0, edge.s1 - Math.max(...rows.map((row) => row.s1))];
  const isPossible = wanted === 'center' ? Math.abs(before - after) < em : wanted === 'right' ? after < before + 0.5 * em : true;
  return isPossible ? wanted : 'left';
}

/** Where the lines of a box wrap. The distance to both edges is the same, and a word that had to go to the next line did not fit. */
function columnIn(edge: { s0: number; s1: number }, rows: readonly TextLine[], ends: readonly TypedEnd[], align: Align): { left: number; right: number } {
  const [s0, s1] = [Math.min(...rows.map((row) => row.s0)), Math.max(...rows.map((row) => row.s1))];
  let width: number;
  if (align === 'center') width = 2 * Math.min((s0 + s1) / 2 - edge.s0, edge.s1 - (s0 + s1) / 2);
  else if (align === 'right') width = s1 - edge.s0 - Math.max(0, edge.s1 - s1);
  else width = edge.s1 - s0 - Math.max(0, s0 - edge.s0);
  rows.forEach((row, i) => {
    const next = rows[i + 1];
    const { end } = ends[i]!;
    if (!next || end === 'break') return;
    const more = end === 'wrap' ? spaceIn(row) + firstWordWidth(next) : next.chars[0]!.width;
    width = Math.min(width, row.s1 - row.s0 + more - 0.05 * row.size);
  });
  width = Math.max(width, ...rows.map((row) => row.s1 - row.s0));
  if (align === 'center') return { left: (s0 + s1 - width) / 2, right: (s0 + s1 + width) / 2 };
  return align === 'right' ? { left: s1 - width, right: s1 } : { left: s0, right: s0 + width };
}

// --- Neighbours -----------------------------------------------------------------------

const overlap = (a: { s0: number; s1: number }, b: { s0: number; s1: number }): number => Math.min(a.s1, b.s1) - Math.max(a.s0, b.s0);

/** Lines of one direction, from top to bottom. */
class LineGrid {
  readonly lines: TextLine[];
  private readonly separators: { s0: number; s1: number; t: number }[];
  private readonly index = new Map<TextLine, number>();

  constructor(lines: TextLine[], rules: Rule[]) {
    this.lines = [...lines].sort((a, b) => b.t - a.t || a.s0 - b.s0);
    this.lines.forEach((line, i) => this.index.set(line, i));
    const decorations = new Set(lines.flatMap((line) => line.chars.flatMap((c) => [c.underline, c.strike])));
    this.separators = rules.flatMap((rule) => {
      const span = decorations.has(rule) ? undefined : ruleSpan(rule, lines[0]!.frame);
      return span && span.s1 - span.s0 > span.t1 - span.t0 ? [{ s0: span.s0, s1: span.s1, t: (span.t0 + span.t1) / 2 }] : [];
    });
  }

  /** The nearest line above (-1) or below (1) that shares some width with this one. */
  neighbour(line: TextLine, direction: 1 | -1, reach = 2.4): TextLine | undefined {
    for (let i = this.index.get(line)! + direction; i >= 0 && i < this.lines.length; i += direction) {
      const other = this.lines[i]!;
      const distance = Math.abs(line.t - other.t);
      if (distance > reach * Math.max(line.size, other.size)) {
        if (distance > reach * 4 * line.size) return undefined;
        continue;
      }
      if (distance > 0.3 * Math.max(line.size, other.size) && overlap(line, other) > 0) return other;
    }
    return undefined;
  }

  /** Whether something short stands next to this line, as in the cells of a table. */
  isTableRow(line: TextLine): boolean {
    const at = this.index.get(line)!;
    for (const step of [-1, 1]) {
      for (let i = at + step; i >= 0 && i < this.lines.length && Math.abs(this.lines[i]!.t - line.t) < 0.1 * line.size; i += step) {
        const other = this.lines[i]!;
        const gap = Math.max(line.s0 - other.s1, other.s0 - line.s1);
        if (other.s1 - other.s0 < 8 * line.size && gap > 0.5 * line.size) return true;
      }
    }
    return false;
  }

  /** Whether a list mark stands on its own in front of this line. */
  hasBullet(line: TextLine): boolean {
    const at = this.index.get(line)!;
    for (const step of [-1, 1]) {
      for (let i = at + step; i >= 0 && i < this.lines.length && Math.abs(this.lines[i]!.t - line.t) < 0.35 * line.size; i += step) {
        const other = this.lines[i]!;
        const gap = line.s0 - other.s1;
        if (gap > 0 && gap < 4 * line.size && visible(other).length <= 5 && LIST_MARK.test(`${textOf(other)} `)) return true;
      }
    }
    return false;
  }

  isSeparated(above: TextLine, below: TextLine): boolean {
    const width = Math.min(above.s1 - above.s0, below.s1 - below.s0);
    const span = { s0: Math.max(above.s0, below.s0), s1: Math.min(above.s1, below.s1) };
    return this.separators.some((r) => r.t < above.t + 0.1 * above.size && r.t > below.t + 0.45 * below.size && overlap(r, span) > 0.6 * Math.min(width, span.s1 - span.s0));
  }

  /** Runs of lines where each one is directly below the other. */
  chains(): TextLine[][] {
    const next = new Map<TextLine, TextLine>();
    const hasPrevious = new Set<TextLine>();
    for (const line of this.lines) {
      const below = this.neighbour(line, 1);
      if (!below || this.neighbour(below, -1) !== line || this.isSeparated(line, below)) continue;
      next.set(line, below);
      hasPrevious.add(below);
    }
    return this.lines.filter((line) => !hasPrevious.has(line)).map((first) => {
      const chain = [first];
      for (let line = next.get(first); line; line = next.get(line)) chain.push(line);
      return chain;
    });
  }
}

// --- Paragraphs -----------------------------------------------------------------------

interface Paragraph {
  lines: TextLine[];
  ends: LineEnd[];
  align: Align;
  left: number;
  right: number;
}

const visible = (line: TextLine): TextChar[] => line.chars.filter((c) => !isSpace(c));
const textOf = (line: TextLine): string => line.chars.map((c) => c.text).join('');
const center = (line: TextLine): number => (line.s0 + line.s1) / 2;
const sameSize = (a: TextLine, b: TextLine): boolean => Math.abs(a.size - b.size) <= 0.1 * Math.max(a.size, b.size);

const LIST_MARK = new RegExp(
  [
    String.raw`^\s*(?:[•◦▪▫■□●○‣⁃∙·\uf0b7\uf0a7]|[–—*\ufffd-]\s|\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]\s`,
    // Chinese and Japanese ones have no space behind them.
    String.raw`[①-⑳㈠-㈩]|[（(][一二三四五六七八九十]{1,3}[）)]|（(?:\d{1,3}|[a-zA-Z])）|[一二三四五六七八九十]{1,3}、|\d{1,3}、(?!\d)|[０-９ａ-ｚＡ-Ｚ]{1,2}[．）、\s])`,
  ].join('|'),
);

/** Width up to the first place where a line could wrap. */
function firstWordWidth(line: TextLine): number {
  const chars = line.chars.slice(line.chars.findIndex((c) => !isSpace(c)));
  const last = chars.find((c, i) => {
    const next = chars[i + 1];
    return !next || isSpace(next) || (i > 0 && /[-\u2013\u2014]$/.test(c.text)) || breaksBetween(c.text, next.text);
  })!;
  return last.s + last.width - chars[0]!.s;
}

function spaceIn(line: TextLine): number {
  const widths = line.chars.filter(isSpace).map((c) => c.width);
  return widths.length ? median(widths) : 0.27 * line.size;
}

/** Usual distance between words, with everything that widens or narrows the spaces. */
export function wordGap(line: { chars: TextChar[] }): number {
  const gaps: number[] = [];
  let last: TextChar | undefined;
  let hasSpace = false;
  for (const char of line.chars) {
    if (isSpace(char)) {
      hasSpace = true;
      continue;
    }
    if (last && hasSpace) gaps.push(char.s - last.s - last.width);
    last = char;
    hasSpace = false;
  }
  return median(gaps);
}

const markOf = (line: TextLine, end: 'first' | 'last'): unknown => {
  const chars = visible(line);
  const marked = (end === 'first' ? chars[0] : chars.at(-1))?.glyphs[0]?.show.state.marked;
  return marked?.mcid === undefined ? undefined : `${marked.unit.id}|${marked.mcid}`;
};

const lookOf = (char: TextChar): string => {
  const { font, fill } = char.glyphs[0]!.show.state;
  return `${font!.font.family}|${font!.font.bold}|${font!.font.italic}|${fill.css}`;
};

/** Whether nearly all letters of a line look the same, and how. */
function dominantLook(line: TextLine): string {
  const counts = new Map<string, number>();
  for (const char of visible(line)) counts.set(lookOf(char), (counts.get(lookOf(char)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]![0];
}

/** Cuts a run of lines into paragraphs. */
function splitChain(chain: TextLine[], grid: LineGrid): Paragraph[] {
  const gaps = chain.slice(1).map((line, i) => chain[i]!.t - line.t);
  const paragraphs: Paragraph[] = [];
  let current: TextLine[] = [chain[0]!];
  let ends: LineEnd[] = [];
  const close = (): void => {
    paragraphs.push({ lines: current, ends: [...ends, 'break'], ...measure(current) });
  };
  for (let i = 0; i + 1 < chain.length; i++) {
    const end = continuation(chain, i, gaps, current, grid);
    if (end) {
      ends.push(end);
      current.push(chain[i + 1]!);
    } else {
      close();
      current = [chain[i + 1]!];
      ends = [];
    }
  }
  close();
  return paragraphs;
}

/** How line `i` runs on into the next one, or undefined when the paragraph ends. */
function continuation(chain: TextLine[], i: number, gaps: number[], paragraph: TextLine[], grid: LineGrid): LineEnd | undefined {
  const a = chain[i]!;
  const b = chain[i + 1]!;
  const em = Math.max(a.size, b.size);
  if (!sameSize(a, b) || a.rtl !== b.rtl) return undefined;
  const gap = gaps[i]!;
  if (gap < 0.75 * em || gap > 2.1 * em) return undefined;
  // More space than between the lines before or after: a new paragraph.
  const before = paragraph.length > 1 ? median(paragraph.slice(1).map((line, k) => paragraph[k]!.t - line.t)) : undefined;
  if (before !== undefined && Math.abs(gap - before) > 0.12 * before) return undefined;
  const after = chain[i + 2] && sameSize(b, chain[i + 2]!) ? gaps[i + 1]! : undefined;
  if (before === undefined && after !== undefined && gap > 1.15 * after) return undefined;

  const text = textOf(a).trimEnd();
  const next = textOf(b).trimStart();
  const start = visible(b)[0]!;
  if (start.t - b.t > 0.15 * em && start.size < 0.85 * b.size) return undefined; // the mark of a footnote
  if (grid.hasBullet(b)) return undefined;
  if (LIST_MARK.test(next) && !(/^[-–—*]/.test(next) && /\w$/.test(text) && Math.abs(b.s0 - a.s0) < 0.1 * em && paragraph.length > 1)) return undefined;

  const edges = columnOf(chain, i);
  const place = placement(paragraph, b, edges);
  if (!place) return undefined;
  const roomLeft = place === 'center' ? edges.width - (a.s1 - a.s0) : place === 'right' ? a.s0 - edges.left : edges.right - a.s1;
  const hyphenated = hyphenation(text, next, a, b);
  const isSpaceless = isTight(textOf(a), next);
  const letters = visible(a).length;
  const fits = spaceIn(a) + firstWordWidth(b) <= roomLeft + 0.05 * em;
  // Ragged text can end early, and centred text does not show how wide its column is, but a sentence that goes on tells.
  const isLong = place === 'left' ? letters >= 24 && a.s1 - a.s0 > 0.55 * (edges.right - edges.left) : letters >= 20;
  const isMono = visible(a)[0]!.glyphs[0]!.show.state.font!.font.mono;
  const goesOn = isLong && !isMono && /[,\p{Ll}]$/u.test(text) && /^\p{Ll}/u.test(next);
  if (fits && !hyphenated && !goesOn) return undefined;

  // The next word did not fit. With few lines to compare, that alone proves little.
  let score = 0;
  const marks = [markOf(a, 'last'), markOf(b, 'first')];
  if (marks[0] !== undefined && marks[0] === marks[1]) score += 3;
  else if (marks[0] !== undefined && marks[1] !== undefined) score -= 1;
  if (hyphenated) score += 3;
  if (isMono) score -= 2; // program code and data
  if (place !== 'left') score -= 1; // centred and right-aligned lines are mostly set one by one
  if (place !== 'right') score += edges.support >= 2 ? 3 : edges.support === 1 ? 1.5 : 0;
  if (/^\p{Ll}/u.test(next)) score += 2.5;
  if (/[,;\p{Ll}]$/u.test(text)) score += 0.5;
  if (/[:]$/.test(text)) score -= 2;
  if (/[.!?]$/.test(text) && edges.support < 2) score -= 1;
  if (/[.!?:;)]$/.test(text) && !/^\p{Ll}/u.test(next) && endsOnPurpose(chain, i) > 0.5) score -= 3;
  score += letters >= 45 ? 1.5 : letters < 10 ? -3.5 : letters < 18 ? -1 : 0;
  if (grid.isTableRow(a) && grid.isTableRow(b)) score -= 2;
  const [lookA, lookB] = [dominantLook(a), dominantLook(b)];
  if (lookA !== lookB && lookOf(visible(a).at(-1)!) !== lookOf(visible(b)[0]!)) score -= 3;
  if (score < 1.5) return undefined;
  return isSpaceless ? 'hyphen' : 'wrap';
}

/** The share of other lines around line `i` that end although there was room for the next word. */
function endsOnPurpose(chain: TextLine[], i: number): number {
  const { right } = columnOf(chain, i);
  let ends = 0;
  let all = 0;
  for (let k = Math.max(0, i - 14); k < Math.min(chain.length - 1, i + 14); k++) {
    const [a, b] = [chain[k]!, chain[k + 1]!];
    if (k === i || !sameSize(a, chain[i]!) || !sameSize(a, b)) continue;
    all++;
    if (spaceIn(a) + firstWordWidth(b) <= right - a.s1) ends++;
  }
  return all >= 3 ? ends / all : 0;
}

/** Whether a word is split at the end of a line, and the reader should see one word. */
function hyphenation(text: string, next: string, a: TextLine, b: TextLine): boolean {
  if (!/[-\u2010\u00ad]$/.test(text) || !/^\p{L}/u.test(next)) return false;
  return /\p{L}{2,}[-\u2010\u00ad]$|\d-$/u.test(text) || Math.abs(a.s0 - b.s0) < 0.1 * a.size;
}

interface Column {
  left: number;
  right: number;
  width: number;
  /** How many other lines confirm the right edge. */
  support: number;
}

/** The column around line `i`, judged by the lines of the same kind above and below it. */
function columnOf(chain: TextLine[], i: number): Column {
  const a = chain[i]!;
  const near = chain.filter((line, k) => Math.abs(k - i) <= 14 && sameSize(line, a) && Math.abs(line.s0 - a.s0) < 6 * a.size);
  const left = Math.min(...near.map((line) => line.s0));
  const right = Math.max(...near.map((line) => line.s1));
  const full = Math.min(4 * a.size, 0.15 * (right - left));
  const support = near.filter((line) => line !== a && line.s1 > right - full && line.s0 < left + full).length;
  return { left, right, width: Math.max(...near.map((line) => line.s1 - line.s0)), support };
}

/** How a line is aligned with the paragraph above it; undefined when it does not line up. */
function placement(paragraph: TextLine[], next: TextLine, column: Column): Align | undefined {
  const em = next.size;
  const first = paragraph[0]!;
  const rest = paragraph.slice(1);
  const lefts = rest.length ? median(rest.map((line) => line.s0)) : undefined;
  const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance * em;
  if (lefts !== undefined) {
    if (near(next.s0, lefts, 0.15)) return 'left';
  } else {
    if (near(next.s0, first.s0, 0.15)) return 'left';
    const step = next.s0 - first.s0;
    // An indented first line, or a mark that hangs outside.
    if (step < 0 && step > -6 * em && !near(center(first), center(next), 0.2)) return near(next.s0, column.left, 0.3) || first.s1 > column.right - 6 * em ? 'left' : undefined;
    if (step > 0 && step < 6 * em && hangs(first, next)) return 'left';
  }
  const lines = [...paragraph, next];
  if (lines.every((line) => near(line.s1, next.s1, 0.1))) return 'right';
  if (lines.every((line) => near(center(line), center(next), 0.3))) return 'center';
  return undefined;
}

/** Whether a line starts with a list mark and its text lines up with the line below. */
function hangs(first: TextLine, next: TextLine): boolean {
  if (!LIST_MARK.test(`${textOf(first)} `)) return false;
  const gap = first.chars.findIndex((c, i) => i > 0 && isSpace(c));
  const text = first.chars.slice(gap).find((c) => !isSpace(c));
  return text !== undefined && Math.abs(text.s - next.s0) < 0.35 * next.size;
}

/** How far punctuation may stand over the margin of justified text, in ems. */
const HANG = 0.35;

/** Alignment and column of a finished paragraph. */
function measure(lines: TextLine[]): { align: Align; left: number; right: number } {
  const left = Math.min(...lines.map((line) => line.s0));
  const right = Math.max(...lines.map((line) => line.s1));
  if (lines.length === 1) return { align: 'left', left, right };
  const em = lines[0]!.size;
  const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);
  const rest = lines.slice(1);
  const lefts = spread((rest.length > 1 ? rest : lines).map((line) => line.s0));
  const startsLeft = lefts < 0.2 * em;
  if (startsLeft) {
    // Punctuation can hang over the margin. Ragged lines that happen to end together all have the same spaces.
    const full = lines.slice(0, -1);
    const raggedness = spread(full.map((line) => line.s1));
    const isJustified = full.length > 1 && lines.at(-1)!.s1 <= right + 0.01 * em && raggedness < HANG * em && (raggedness < 0.03 * em || spread(full.map(wordGap)) > 0.015 * em);
    return { align: isJustified ? 'justify' : 'left', left, right };
  }
  if (spread(lines.map(center)) < 0.4 * em) return { align: 'center', left, right };
  if (spread(lines.map((line) => line.s1)) < 0.2 * em) return { align: 'right', left, right };
  return { align: 'left', left, right };
}

// --- Blocks -----------------------------------------------------------------------------

function makeBlock(paragraph: Paragraph, grid: LineGrid, pageBox: Box, dividers: ReadonlySet<TextLine> = new Set()): TextBlock {
  const { lines, ends } = paragraph;
  const first = lines[0]!;
  const styles: TextStyle[] = [];
  const styleIndex = new Map<string, number>();
  const styleOf = (char: TextChar, line: TextLine): number => {
    const { show } = char.glyphs[0]!;
    const style = describeStyle(show, char, line);
    const key = styleKey(style);
    let index = styleIndex.get(key);
    if (index === undefined) {
      index = styles.length;
      styles.push(style);
      styleIndex.set(key, index);
    }
    return index;
  };
  const fillers: TextChar[] = [];
  const blockLines = lines.map((line, i): BlockLine => {
    let style = 0;
    const end = ends[i] === 'hyphen' ? line.chars.findLastIndex((char) => !isSpace(char)) + 1 : line.chars.length;
    fillers.push(...line.chars.slice(end));
    const chars = line.chars.slice(0, end).map((char): StyledChar => {
      if (char.glyphs.length > 0) style = styleOf(char, line);
      return { ...char, style };
    });
    if (dividers.has(line)) chars.at(-1)!.text = '\u00ad';
    return { t: line.t, s0: line.s0, s1: line.s1, chars, end: ends[i]! };
  });
  const gaps = lines.slice(1).map((line, i) => lines[i]!.t - line.t);
  const start = first.chars.find((c) => c.glyphs.length > 0)!.glyphs[0]!;
  return {
    id: `t${start.show.order}.${start.index}`,
    frame: first.frame,
    vertical: first.vertical,
    rtl: first.rtl,
    lines: blockLines,
    styles,
    align: lines.length === 1 ? alignmentAmong(first, grid, pageBox) : paragraph.align,
    left: paragraph.left,
    right: paragraph.right,
    hasColumn: lines.length > 1,
    leading: gaps.length ? median(gaps) : 1.2 * first.size,
    order: Math.min(...lines.flatMap((line) => line.chars.flatMap((c) => (c.glyphs[0] ? [c.glyphs[0].show.order] : [])))),
    ...(fillers.length && { fillers }),
  };
}

/** Short paragraphs do not show how wide their column is, but longer ones above or below do. */
function shareColumns(blocks: TextBlock[]): TextBlock[] {
  const isLeft = (block: TextBlock): boolean => block.align === 'left' || block.align === 'justify';
  const models = blocks.filter((block) => block.lines.length > 1 && isLeft(block)).map((block) => ({ ...block, count: block.lines.length, top: block.lines[0]!.t, bottom: block.lines.at(-1)!.t }));
  for (const block of blocks) {
    if (!isLeft(block)) continue;
    const { size, font } = block.styles[0]!;
    const [top, bottom] = [block.lines[0]!.t, block.lines.at(-1)!.t];
    const fits = (model: (typeof models)[number]): boolean => {
      const indent = block.left - model.left;
      return indent > -0.3 * size && indent < 8 * size && block.left < model.right - 4 * size && model.right > block.right - HANG * size && Math.abs(model.styles[0]!.size - size) < 0.1 * size;
    };
    const candidates = models.filter((model) => model.id !== block.id && Math.min(Math.abs(model.bottom - top), Math.abs(bottom - model.top)) < 40 * size && fits(model));
    const long = candidates.filter((model) => model.count > 2);
    const usable = long.length > 0 ? long : candidates;
    const above = usable.filter((model) => model.bottom > top).sort((a, b) => a.bottom - b.bottom)[0];
    const below = usable.filter((model) => model.top < bottom).sort((a, b) => b.top - a.top)[0];
    const found = [above, below].filter((model) => model !== undefined).sort((a, b) => a.right - b.right);
    const [narrow, wide] = [found[0], found.at(-1)];
    if (!narrow || !wide) continue;
    // Ragged paragraphs end a little before the edge. A much wider one is another column.
    const { right } = wide.right - narrow.right < 3 * size ? wide : narrow;
    const isEven = found.some((model) => model.align === 'justify' && model.styles[0]!.font === font);
    if (isEven && (block.lines.length === 1 || (block.lines.length === 2 && block.lines[0]!.s1 > right - HANG * size))) block.align = 'justify';
    block.right = Math.max(block.right, right);
    block.hasColumn = true;
  }
  return blocks;
}

/** A single line on its own: whether it lines up on the right or in the middle with lines near it. */
function alignmentAmong(line: TextLine, grid: LineGrid, pageBox: Box): Align {
  const near = (a: number, b: number, tolerance: number): boolean => Math.abs(a - b) <= tolerance * line.size;
  const votes = { left: 0, right: 0, center: 0 };
  for (const direction of [-1, 1] as const) {
    let at = line;
    for (let i = 0; i < 3; i++) {
      const other = grid.neighbour(at, direction, 3.5);
      if (!other || !sameSize(line, other)) break;
      at = other;
      // Long lines that end together are the lines of a column.
      if (Math.min(line.s1 - line.s0, other.s1 - other.s0) > 12 * line.size) {
        if (near(line.s1, other.s1, 0.1)) votes.left++;
        continue;
      }
      const sides = [near(line.s0, other.s0, 0.1), near(line.s1, other.s1, 0.1), near(center(line), center(other), 0.1)];
      if (sides[0] && !sides[1]) votes.left++;
      else if (sides[1] && !sides[0]) votes.right++;
      else if (sides[2] && !sides[0]) votes.center++;
    }
  }
  if (votes.right > votes.left && votes.right >= votes.center) return 'right';
  if (votes.center > votes.left) return 'center';
  if (votes.left > 0 || line.frame.sin !== 0 || line.frame.cos !== 1) return 'left';
  const middle = (pageBox[0] + pageBox[2]) / 2;
  const isCentered = Math.abs(center(line) - middle) < 0.15 * line.size && line.s0 - pageBox[0] > 0.18 * (pageBox[2] - pageBox[0]);
  return isCentered ? 'center' : 'left';
}

function describeStyle(show: TextShow, char: TextChar, line: TextLine): TextStyle {
  const { state, tm } = show;
  const { ctm } = state;
  const across = Math.hypot(tm[0] * ctm[0] + tm[1] * ctm[2], tm[0] * ctm[1] + tm[1] * ctm[3]);
  const decoration = (rule: Rule | undefined): Decoration | undefined => {
    const span = rule && ruleSpan(rule, line.frame);
    return span && { offset: (span.t0 + span.t1) / 2 - line.t, thickness: span.t1 - span.t0, css: rule.css };
  };
  const underline = decoration(char.underline);
  const strike = decoration(char.strike);
  const rise = char.t - line.t;
  const copies = (char.copies ?? []).map((glyph) => {
    const [s, t] = line.frame.toLine(glyph.x, glyph.y);
    return { ds: s - char.s, dt: t - char.t, show: glyph.show };
  });
  const isOutlined = state.render === 2 && state.stroke.css === state.fill.css && lineWidthOf(show) < 0.12 * char.size;
  return {
    show,
    font: state.font!.font,
    size: char.size,
    fill: state.render % 4 === 1 ? state.stroke : state.fill,
    opacity: state.render % 4 === 1 ? state.strokeAlpha : state.fillAlpha,
    rise: Math.abs(rise) > 0.02 * line.size ? rise : 0,
    spacing: state.charSpacing * state.scale * across,
    copies,
    heavy: isOutlined || copies.some((copy) => copy.show.state.fill.css === state.fill.css),
    ...(underline && { underline }),
    ...(strike && { strike }),
  };
}

/** Width of outlines on the page. */
export function lineWidthOf({ state }: TextShow): number {
  const { ctm } = state;
  return state.lineWidth * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]));
}

function styleKey(style: TextStyle): string {
  const { state, tm } = style.show;
  const { ctm } = state;
  const round = (v: number): number => Math.round(v * 50) / 50;
  const matrix = [tm[0] * ctm[0] + tm[1] * ctm[2], tm[0] * ctm[1] + tm[1] * ctm[3], tm[2] * ctm[0] + tm[3] * ctm[2], tm[2] * ctm[1] + tm[3] * ctm[3]].map((v) => round(v * state.size));
  const line = (d: Decoration | undefined): string => (d ? `${round(d.offset)},${round(d.thickness)},${d.css}` : '');
  return [
    style.font.key, ...matrix, round(state.scale), style.fill.ops, state.stroke.ops, state.fillAlpha, state.strokeAlpha, state.render, state.lineWidth, state.blended,
    Math.round(style.rise * 5), round(style.spacing), line(style.underline), line(style.strike), style.copies.map((copy) => copy.show.state.fill.css).join(),
  ].join('|');
}
