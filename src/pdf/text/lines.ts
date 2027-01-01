/**
 * Puts the glyphs of a page together to lines of text. PDF files place glyphs
 * freely: a line can be drawn in any number of pieces and in any order, spaces
 * are often just gaps, accents can be separate, and bold text is sometimes
 * printed twice. The result reads like the page looks.
 *
 * Positions are measured along the line: `s` in reading direction, `t` upwards
 * at right angles to it. For text that is not turned, s = x and t = y.
 */
import type { PageContent, Rule, ShownGlyph, TextShow } from './content';

/** One character as a reader sees it. */
export interface TextChar {
  /** Usually one letter, several for a ligature, U+FFFD when the file does not say. */
  text: string;
  /** What draws it, main glyph first; empty for a gap that is not drawn. */
  glyphs: ShownGlyph[];
  /** Those of the glyphs that draw the whole letter again, for bold or shadowed text. */
  copies?: ShownGlyph[];
  s: number;
  t: number;
  width: number;
  size: number;
  /** A space that exists only as a gap. */
  gap?: true;
  underline?: Rule;
  strike?: Rule;
}

export interface TextLine {
  frame: Frame;
  vertical: boolean;
  /** Baseline, and the size of the letters that stand on it. */
  t: number;
  size: number;
  chars: TextChar[];
  /** Extent without spaces at the ends. */
  s0: number;
  s1: number;
  rtl: boolean;
}

/** The turned coordinate system of a line. */
export class Frame {
  readonly angle: number;

  constructor(
    readonly cos: number,
    readonly sin: number,
  ) {
    this.angle = Math.atan2(sin, cos);
  }

  static along(dx: number, dy: number): Frame {
    const length = Math.hypot(dx, dy) || 1;
    const snap = (v: number): number => (Math.abs(v) < 1e-6 ? 0 : Math.abs(v) > 1 - 1e-9 ? Math.sign(v) : v);
    return new Frame(snap(dx / length), snap(dy / length));
  }

  toLine(x: number, y: number): [s: number, t: number] {
    return [x * this.cos + y * this.sin, y * this.cos - x * this.sin];
  }

  toPage(s: number, t: number): [x: number, y: number] {
    return [s * this.cos - t * this.sin, s * this.sin + t * this.cos];
  }
}

const SPACE = /^[\s\u00a0]*$/;
export const isSpace = (char: { text: string }): boolean => SPACE.test(char.text);
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/** Accents that some fonts draw as letters of their own, and the marks they stand for. */
const ACCENTS: Record<string, string> = {
  '`': '\u0300', '\u00b4': '\u0301', '^': '\u0302', '\u02c6': '\u0302', '~': '\u0303', '\u02dc': '\u0303', '\u00af': '\u0304', '\u02d8': '\u0306',
  '\u02d9': '\u0307', '\u00a8': '\u0308', '\u02da': '\u030a', '\u02dd': '\u030b', '\u02c7': '\u030c', '\u00b8': '\u0327', '\u02db': '\u0328',
};

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
}

const end = (char: TextChar): number => char.s + char.width;

/** Of letters that the file does not explain, only the glyphs can tell. */
const isSameLetter = (a: TextChar, b: TextChar): boolean => a.text === b.text && (a.text !== '\ufffd' || a.glyphs[0]!.code === b.glyphs[0]!.code);

/** Pieces of one direction, collected in drawing order. */
class Direction {
  readonly chunks: Chunk[] = [];
  private last: TextChar | undefined;
  private readonly cells = new Map<number, TextChar[]>();
  /** Lines at right angles to the text, such as the vertical lines of a table. */
  readonly bars: { s: number; low: number; high: number }[];

  constructor(
    readonly frame: Frame,
    readonly vertical: boolean,
    rules: Rule[],
  ) {
    this.bars = rules.flatMap((rule) => {
      const span = ruleSpan(rule, frame);
      return span && span.s1 - span.s0 < span.t1 - span.t0 ? [{ s: (span.s0 + span.s1) / 2, low: span.t0, high: span.t1 }] : [];
    });
  }

  add(char: TextChar): void {
    if (this.joinTwin(char) || this.joinAccent(char)) return;
    const chunk = this.chunks.at(-1);
    const previous = this.last;
    if (chunk && previous && chunk.chars.at(-1) === previous && this.follows(previous, char)) chunk.add(char);
    else this.chunks.push(new Chunk(char));
    this.last = char;
    const key = cellKey(char.s, char.t);
    const cell = this.cells.get(key);
    if (cell) cell.push(char);
    else this.cells.set(key, [char]);
  }

  /** The next glyph of the same string, or a string that continues where this one stops. */
  private follows(a: TextChar, b: TextChar): boolean {
    const em = Math.max(a.size, b.size);
    if (Math.abs(a.t - b.t) > 0.06 * em || Math.min(a.size, b.size) < 0.45 * em) return false;
    const gap = b.s - end(a);
    const sameShow = a.glyphs[0]!.show === b.glyphs[0]!.show;
    if (gap < -0.5 * em || b.s < a.s - 0.05 * em || gap > (sameShow ? 1.2 : 0.4) * em) return false;
    return !this.isBarred(a, b);
  }

  /** Whether a line of a table runs between two characters. */
  isBarred(a: TextChar, b: TextChar): boolean {
    const from = end(a);
    if (this.bars.length === 0 || b.s - from < 0.1 * a.size) return false;
    const middle = Math.max(a.t, b.t) + 0.3 * a.size;
    return this.bars.some((bar) => bar.s > from - 0.05 * a.size && bar.s < b.s + 0.05 * a.size && bar.low < middle && bar.high > middle);
  }

  /** A letter printed again at the same place makes text look bold; both copies are one character. */
  private joinTwin(char: TextChar): boolean {
    const near = 0.12 * char.size;
    for (let i = -1; i <= 1; i++) {
      for (let k = -1; k <= 1; k++) {
        for (const other of this.cells.get(cellKey(char.s + i * CELL, char.t + k * CELL)) ?? []) {
          if (
            isSameLetter(other, char) && Math.abs(other.s - char.s) < near && Math.abs(other.t - char.t) < near &&
            Math.abs(other.size - char.size) < near && other.glyphs[0]!.show !== char.glyphs[0]!.show
          ) {
            const [below, above] = [other.glyphs[0]!, char.glyphs[0]!];
            if (below.show.state.fill.css !== above.show.state.fill.css) {
              // The copy on top is what one sees, the other one is a shadow.
              Object.assign(other, { s: char.s, t: char.t, width: char.width, size: char.size, glyphs: [...char.glyphs, ...other.glyphs], copies: [...(other.copies ?? []), below] });
            } else {
              other.glyphs.push(...char.glyphs);
              (other.copies ??= []).push(above);
            }
            return true;
          }
        }
      }
    }
    return false;
  }

  private joinAccent(char: TextChar): boolean {
    const { last } = this;
    if (!last || Math.abs(last.t - char.t) > 0.6 * char.size) return false;
    if (/^\p{M}+$/u.test(char.text) && Math.abs(char.s - end(last)) < char.size) {
      last.text = (last.text + char.text).normalize('NFC');
      last.glyphs.push(...char.glyphs);
      return true;
    }
    const compose = (letter: TextChar, accent: TextChar): string | undefined => {
      const mark = ACCENTS[accent.text];
      const middle = accent.s + accent.width / 2;
      if (!mark || !/^\p{L}$/u.test(letter.text) || middle < letter.s - 0.05 * letter.size || middle > end(letter) + 0.05 * letter.size) return undefined;
      const text = (letter.text === '\u0131' ? 'i' : letter.text === '\u0237' ? 'j' : letter.text) + mark;
      const composed = text.normalize('NFC');
      return [...composed].length === 1 ? composed : undefined;
    };
    const after = compose(last, char);
    if (after) {
      last.text = after;
      last.glyphs.push(...char.glyphs);
      return true;
    }
    const before = compose(char, last);
    if (before) {
      const accent = last.glyphs;
      Object.assign(last, char, { text: before, glyphs: [...char.glyphs, ...accent] });
      this.chunks.at(-1)!.measure();
      return true;
    }
    return false;
  }
}

const CELL = 3;
const cellKey = (s: number, t: number): number => Math.round(s / CELL) * 65_537 + Math.round(t / CELL);

class Chunk {
  chars: TextChar[];
  s0 = 0;
  s1 = 0;
  t = 0;
  size = 0;

  constructor(first: TextChar) {
    this.chars = [first];
    this.measure();
  }

  add(char: TextChar): void {
    this.chars.push(char);
    this.s1 = Math.max(this.s1, end(char));
    this.s0 = Math.min(this.s0, char.s);
    if (char.size > this.size) {
      this.size = char.size;
      this.t = char.t;
    }
  }

  measure(): void {
    this.size = Math.max(...this.chars.map((c) => c.size));
    this.t = this.chars.find((c) => c.size === this.size)!.t;
    this.s0 = Math.min(...this.chars.map((c) => c.s));
    this.s1 = Math.max(...this.chars.map(end));
  }
}

/** How far a line runs along and across the reading direction; undefined when it is slanted against it. */
export function ruleSpan(rule: Rule, frame: Frame): { s0: number; s1: number; t0: number; t1: number } | undefined {
  if (frame.cos !== 0 && frame.sin !== 0) return undefined;
  const [x0, y0, x1, y1] = rule.box;
  const [sa, ta] = frame.toLine(x0, y0);
  const [sb, tb] = frame.toLine(x1, y1);
  return { s0: Math.min(sa, sb), s1: Math.max(sa, sb), t0: Math.min(ta, tb), t1: Math.max(ta, tb) };
}

function directionOf(show: TextShow): [number, number] {
  const { tm, state } = show;
  const { ctm, size, scale } = state;
  // The font's vertical axis for text that runs down the page, else its horizontal one.
  const [a, b] = show.state.font!.font.vertical ? [-tm[2], -tm[3]] : [tm[0] * Math.sign(size * scale || 1), tm[1] * Math.sign(size * scale || 1)];
  return [a * ctm[0] + b * ctm[2], a * ctm[1] + b * ctm[3]];
}

/** All lines of a page, in no particular order. */
export function readLines(content: PageContent, shows: readonly TextShow[]): TextLine[] {
  const directions = new Map<string, Direction>();
  for (const show of shows) {
    const { vertical } = show.state.font!.font;
    const [dx, dy] = directionOf(show);
    const key = `${Math.round((Math.atan2(dy, dx) * 180 * 5) / Math.PI) % 1800}${vertical ? 'v' : ''}`;
    let direction = directions.get(key);
    if (!direction) directions.set(key, (direction = new Direction(Frame.along(dx, dy), vertical, content.rules)));
    for (const glyph of show.glyphs) {
      const [s, t] = direction.frame.toLine(glyph.x, glyph.y);
      direction.add({ text: glyph.text ?? '\ufffd', glyphs: [glyph], s, t, width: glyph.width, size: show.size || 1 });
    }
  }
  return [...directions.values()].flatMap((direction) => {
    const lines = assemble(direction);
    findDecorations(lines, content.rules, direction.frame);
    return lines;
  });
}

/** Joins the pieces that stand next to each other on a baseline, and what is raised or lowered next to it. */
function assemble(direction: Direction): TextLine[] {
  const BAND = 12;
  const open = new Map<number, Chunk[]>();
  const band = (t: number): number => Math.floor(t / BAND);
  const done: Chunk[] = [];
  const place = (chunk: Chunk): void => {
    const key = band(chunk.t);
    const list = open.get(key);
    if (list) list.push(chunk);
    else open.set(key, [chunk]);
  };
  for (const chunk of [...direction.chunks].sort((a, b) => a.s0 - b.s0)) {
    let best: Chunk | undefined;
    let bestCost = Infinity;
    const reach = Math.ceil((0.8 * chunk.size) / BAND) + 1;
    for (let key = band(chunk.t) - reach; key <= band(chunk.t) + reach; key++) {
      for (const line of open.get(key) ?? []) {
        const cost = joinCost(direction, line, chunk);
        if (cost < bestCost) [best, bestCost] = [line, cost];
      }
    }
    if (best) {
      const before = band(best.t);
      best.chars.push(...chunk.chars);
      best.measure();
      if (band(best.t) !== before) {
        const list = open.get(before)!;
        list.splice(list.indexOf(best), 1);
        place(best);
      }
    } else {
      done.push(chunk);
      place(chunk);
    }
  }
  return done.flatMap((chunk) => finishLine(chunk, direction));
}

/** How badly a piece fits behind a line; Infinity when it does not belong there. */
function joinCost(direction: Direction, line: Chunk, piece: Chunk): number {
  const em = Math.max(line.size, piece.size);
  const rise = piece.t - line.t;
  const a = line.chars.at(-1)!;
  const b = piece.chars[0]!;
  const gap = piece.s0 - line.s1;
  if (Math.abs(rise) <= 0.06 * em) {
    if (Math.min(line.size, piece.size) < 0.45 * em || gap < -0.3 * em || gap > gapLimit(line, a, b) * em || direction.isBarred(a, b)) return Infinity;
    return Math.abs(gap);
  }
  // Raised or lowered: smaller than the line, or a letter or two of it.
  const [small, large] = piece.size <= line.size ? [piece, line] : [line, piece];
  const offset = small.t - large.t;
  const isSmall = small.size <= 0.9 * large.size;
  if (offset > (isSmall ? 0.65 : 0.35) * large.size || offset < -0.4 * large.size || (!isSmall && small.chars.length > 2)) return Infinity;
  if (small.size < 0.35 * large.size || direction.isBarred(a, b)) return Infinity;
  // Next to the line, or below or above something else that is raised or lowered there.
  const stacked = Math.abs(a.t - line.t) > 0.06 * em && Math.sign(a.t - line.t) !== Math.sign(offset);
  const base = stacked ? line.chars.filter((c) => Math.abs(c.t - line.t) <= 0.06 * em).at(-1) : undefined;
  const distance = base ? piece.s0 - end(base) : gap;
  return distance < -0.25 * em || distance > 0.35 * em ? Infinity : Math.abs(distance) + 0.1 * em;
}

/** Widest gap, in ems, that still reads as a space. */
function gapLimit(line: Chunk, a: TextChar, b: TextChar): number {
  const before = a.glyphs[0]!.show;
  const after = b.glyphs[0]!.show;
  const [marked, next] = [before.state.marked, after.state.marked];
  const adjacent = Math.abs(after.order - before.order) <= 1 && after.textObject === before.textObject;
  if (adjacent || (marked && marked === next && marked.mcid !== undefined)) {
    // Justified lines can have very wide spaces, but then all of them are wide.
    const gaps = line.chars.flatMap((c, i) => {
      const previous = line.chars[i - 1];
      const width = isSpace(c) ? c.width : previous && !isSpace(previous) ? c.s - end(previous) : 0;
      return width > 0.15 * c.size ? [width / c.size] : [];
    });
    return gaps.length >= 3 ? Math.min(2.5, Math.max(1, 1.7 * median(gaps))) : 1;
  }
  return marked && next && marked !== next ? 0.5 : 0.7;
}

function finishLine(chunk: Chunk, { frame, vertical }: Direction): TextLine[] {
  const { chars } = chunk;
  const first = chars.findIndex((c) => !isSpace(c));
  if (first < 0) return [];
  const visible = chars.filter((c) => !isSpace(c));
  const { size, t } = mainSize(visible);
  const line: TextLine = {
    frame, vertical, t, size, chars: [], rtl: isRightToLeft(visible),
    s0: Math.min(...visible.map((c) => c.s)), s1: Math.max(...visible.map(end)),
  };
  // Letters that are all set apart have wide gaps too: what counts is how much wider a gap is than the others.
  const extra = (a: TextChar, b: TextChar): number => {
    const { state, tm } = a.glyphs[0]!.show;
    return b.s - end(a) - state.charSpacing * state.scale * Math.hypot(tm[0] * state.ctm[0] + tm[1] * state.ctm[2], tm[0] * state.ctm[1] + tm[1] * state.ctm[3]);
  };
  const gaps = chars.flatMap((b, i) => (i > 0 && !isSpace(b) && !isSpace(chars[i - 1]!) ? [extra(chars[i - 1]!, b)] : []));
  const usual = gaps.length >= 4 ? median(gaps) : 0;
  const tracking = usual > 0.05 * chunk.size ? usual : 0;
  chars.forEach((char, i) => {
    const previous = chars[i - 1];
    if (previous && !isSpace(previous) && !isSpace(char)) {
      const gap = extra(previous, char) - tracking;
      const em = Math.max(previous.size, char.size);
      if (gap > Math.min(0.17, 0.55 * spaceWidth(previous)) * em) {
        line.chars.push({ text: ' ', glyphs: [], s: end(previous), t, width: char.s - end(previous), size: previous.size, gap: true });
      }
    }
    line.chars.push(char);
  });
  return [line];
}

/** The size that most of a line is set in, and the baseline of those letters. */
function mainSize(chars: TextChar[]): { size: number; t: number } {
  const weights = new Map<number, number>();
  const key = (char: TextChar): number => Math.round(char.size * 10);
  for (const char of chars) weights.set(key(char), (weights.get(key(char)) ?? 0) + (char.width + 0.1 * char.size) * char.size);
  const main = [...weights].sort((a, b) => b[1] - a[1])[0]![0];
  const typical = chars.filter((char) => key(char) === main);
  return { size: typical[0]!.size, t: median(typical.map((char) => char.t)) };
}

/** Width of the font's own space in ems, or a usual one. */
function spaceWidth(char: TextChar): number {
  const { font } = char.glyphs[0]!.show.state.font!;
  const width = font.spaceWidth;
  return width !== undefined && width > 0.1 ? width : 0.3;
}

function isRightToLeft(chars: TextChar[]): boolean {
  const rtl = chars.filter((c) => RTL.test(c.text)).length;
  return rtl > 0 && rtl >= chars.filter((c) => /\p{L}/u.test(c.text)).length / 2;
}

/** Finds the underlines and strikethroughs among the thin lines of a page. */
function findDecorations(lines: TextLine[], rules: Rule[], frame: Frame): void {
  for (const rule of rules) {
    const span = ruleSpan(rule, frame);
    if (!span || span.s1 - span.s0 <= span.t1 - span.t0) continue;
    const middle = (span.t0 + span.t1) / 2;
    const thickness = span.t1 - span.t0;
    let best: { line: TextLine; kind: 'underline' | 'strike'; distance: number } | undefined;
    for (const line of lines) {
      const em = line.size;
      const offset = (middle - line.t) / em;
      const kind = offset >= -0.4 && offset <= 0 ? 'underline' : offset >= 0.15 && offset <= 0.45 ? 'strike' : undefined;
      if (!kind || thickness > 0.16 * em || span.s0 < line.s0 - 0.35 * em || span.s1 > line.s1 + 0.35 * em || span.s1 - span.s0 < 0.4 * em) continue;
      const distance = Math.abs(offset - (kind === 'underline' ? -0.12 : 0.28));
      if (!best || distance < best.distance) best = { line, kind, distance };
    }
    if (!best) continue;
    for (const char of best.line.chars) {
      const center = char.s + char.width / 2;
      if (center > span.s0 - 0.05 * char.size && center < span.s1 + 0.05 * char.size) char[best.kind] = rule;
    }
  }
}
