/**
 * A text that has been laid out, seen by someone who edits it: where the caret
 * is, what a click hits, what a selection covers. Offsets are those of the
 * text field (see typing.ts), positions those of the block: `s` along the
 * lines, and upwards from the block's origin.
 */
import type { StyleInfo } from '../../pdf/text/model';
import type { Placement } from '../../pdf/text/reflow';
import { sizeOf, type StyledText } from './typing';

export interface Position {
  offset: number;
  /** Where a line breaks inside a word, the same offset is at the end of the line and at the beginning of the next: this is the end. */
  isLineEnd?: boolean;
}

export interface LineBox {
  s0: number;
  s1: number;
  top: number;
  bottom: number;
}

const isSpace = (text: string): boolean => /^\s+$/.test(text);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const words = new Intl.Segmenter(undefined, { granularity: 'word' });
/** Width of a selected line end, in ems. */
const LINE_END = 0.3;

export class TextLayout {
  /** Offset of every character, and of the end. */
  private readonly offsets: number[] = [0];

  constructor(
    readonly text: StyledText,
    readonly placement: Placement,
    /** How far the letters of a font reach above and below (negative) the baseline, in ems. */
    private readonly extent: (font: string) => { ascent: number; descent: number },
  ) {
    for (const char of text.chars) this.offsets.push(this.offsets.at(-1)! + sizeOf(char));
  }

  get lineCount(): number {
    return this.placement.lines.length;
  }

  get length(): number {
    return this.offsets.at(-1)!;
  }

  lineOf({ offset, isLineEnd }: Position): number {
    const { lines } = this.placement;
    const next = lines.findIndex((line) => this.offsets[line.to]! > offset || (isLineEnd && this.offsets[line.to] === offset));
    return next < 0 ? lines.length - 1 : next;
  }

  caret(position: Position): { s: number; line: number; top: number; bottom: number } {
    const index = this.lineOf(position);
    const line = this.placement.lines[index]!;
    let before = -1;
    for (let i = line.from; i < line.to && this.offsets[i]! < position.offset; i++) before = i;
    const { chars, styles } = this.text;
    const nearest = before >= 0 ? before : line.from < line.to ? line.from : line.from - 1;
    const style = styles[chars[nearest]?.style ?? 0]!;
    return { s: this.along(index, position.offset), line: index, ...this.reach([style], line.t) };
  }

  /** Distance of an offset along its line. */
  private along(index: number, offset: number): number {
    const { s, width, lines } = this.placement;
    const line = lines[index]!;
    let end = line.s0;
    for (let i = line.from; i < line.to; i++) {
      const [start, stop] = [this.offsets[i]!, this.offsets[i + 1]!];
      if (offset < stop) return s[i]! + (width[i]! * Math.max(0, offset - start)) / (stop - start);
      end = s[i]! + width[i]!;
    }
    return end;
  }

  private reach(styles: Iterable<StyleInfo>, t: number): { top: number; bottom: number } {
    let [top, bottom] = [-Infinity, Infinity];
    for (const { font, size, rise } of styles) {
      const { ascent, descent } = this.extent(font);
      [top, bottom] = [Math.max(top, t + rise + ascent * size), Math.min(bottom, t + rise + descent * size)];
    }
    return { top, bottom };
  }

  /** Height of a line with everything on it. */
  private lineReach(index: number): { top: number; bottom: number } {
    const { chars, styles } = this.text;
    const line = this.placement.lines[index]!;
    const used = new Set(chars.slice(line.from, Math.max(line.to, line.from + 1)).map((char) => styles[char.style]!));
    if (used.size === 0) used.add(styles[chars[line.from - 1]?.style ?? 0]!);
    return this.reach(used, line.t);
  }

  /** The caret position nearest to a point. */
  hit(s: number, t: number): Position {
    const last = this.lineCount - 1;
    let index = 0;
    while (index < last && t < (this.lineReach(index).bottom + this.lineReach(index + 1).top) / 2) index++;
    return this.hitLine(index, s);
  }

  private hitLine(index: number, at: number): Position {
    const { s, width, lines } = this.placement;
    const { chars } = this.text;
    const { from } = lines[index]!;
    const to = this.visibleEnd(index);
    for (let i = from; i < to; i++) {
      const { text } = chars[i]!;
      if (sizeOf(chars[i]!) === 0) continue;
      // One glyph can stand for several letters.
      const letters = text.length > 1 ? [...graphemes.segment(text)] : [{ index: 0 }];
      const step = width[i]! / letters.length;
      for (let k = 0; k < letters.length; k++) if (at < s[i]! + step * (k + 0.5)) return { offset: this.offsets[i]! + letters[k]!.index };
    }
    return this.endOf(index, to);
  }

  /** The characters of a line without the spaces or line end behind them. */
  private visibleEnd(index: number): number {
    const { chars } = this.text;
    const { from, to, end } = this.placement.lines[index]!;
    let last = to;
    if (end === 'break') return last > from && chars[last - 1]!.text === '\n' ? last - 1 : last;
    while (last > from && isSpace(chars[last - 1]!.text)) last--;
    return last;
  }

  private endOf(index: number, to: number): Position {
    const offset = this.offsets[to]!;
    return index < this.lineCount - 1 && offset === this.offsets[this.placement.lines[index + 1]!.from] ? { offset, isLineEnd: true } : { offset };
  }

  /** The position one line further up or down, at the distance `s` along the line. */
  vertical(position: Position, direction: 1 | -1, s: number): Position {
    const index = this.lineOf(position) + direction;
    if (index < 0) return { offset: 0 };
    return index >= this.lineCount ? { offset: this.length } : this.hitLine(index, s);
  }

  lineEdge(position: Position, edge: 'start' | 'end'): Position {
    const index = this.lineOf(position);
    return edge === 'start' ? { offset: this.offsets[this.placement.lines[index]!.from]! } : this.endOf(index, this.visibleEnd(index));
  }

  /** What a selection covers, line by line. */
  boxes(from: number, to: number): LineBox[] {
    const { chars, styles } = this.text;
    return this.placement.lines.flatMap((line, index) => {
      const [start, end] = [Math.max(from, this.offsets[line.from]!), Math.min(to, this.offsets[line.to]!)];
      if (start >= end) return [];
      const last = chars[line.to - 1]!;
      const lineEnd = end === this.offsets[line.to] && last.text === '\n' ? LINE_END * styles[last.style]!.size : 0;
      return [{ s0: this.along(index, start), s1: this.along(index, end) + lineEnd, ...this.lineReach(index) }];
    });
  }

  /** The box around the whole text. */
  get frame(): LineBox {
    const { lines } = this.placement;
    return {
      s0: Math.min(...lines.map((line) => line.s0)),
      s1: Math.max(...lines.map((line) => line.s1)),
      top: this.lineReach(0).top,
      bottom: this.lineReach(lines.length - 1).bottom,
    };
  }
}

/** The word at an offset, for a double click. */
export function wordAt(text: string, offset: number): [number, number] {
  let before: [number, number] | undefined;
  for (const { index, segment, isWordLike } of words.segment(text)) {
    const end = index + segment.length;
    if (offset < end) return !isWordLike && index === offset && before ? before : [index, end];
    before = isWordLike && end === offset ? [index, end] : undefined;
  }
  return before ?? [offset, offset];
}

/** The paragraph at an offset, for a triple click. */
export function paragraphAt(text: string, offset: number): [number, number] {
  const end = text.indexOf('\n', offset);
  return [offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1, end < 0 ? text.length : end];
}
