/** Sets text the way a word processor would, as raw drawing instructions. */
import { Font, FontNames } from '@cantoo/pdf-lib/standard-fonts';

const metrics = new Map<string, Font>();
const metricsOf = (name: FontNames): Font => metrics.get(name) ?? metrics.set(name, Font.load(name)).get(name)!;

const GLYPHS: Record<string, string> = { ' ': 'space', '.': 'period', ',': 'comma', '-': 'hyphen', ':': 'colon', '(': 'parenleft', ')': 'parenright', "'": 'quotesingle', '$': 'dollar', '%': 'percent', '/': 'slash', '&': 'ampersand' };
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

export function textWidth(text: string, size: number, font: FontNames = FontNames.Helvetica): number {
  const m = metricsOf(font);
  return [...text].reduce((sum, c) => sum + ((m.getWidthOfGlyph(GLYPHS[c] ?? DIGITS[Number.parseInt(c, 10)] ?? c) ?? 500) * size) / 1000, 0);
}

export interface TypesetOptions {
  x: number;
  y: number;
  width: number;
  size?: number;
  leading?: number;
  align?: 'left' | 'center' | 'right' | 'justify';
  /** Extra space before the first line. */
  indent?: number;
  resource?: string;
}

/** Wraps `text` at `width`; returns the instructions, the lines and the position below the last one. */
export function typeset(text: string, options: TypesetOptions): { content: string; lines: string[]; y: number } {
  const { x, width, size = 10, leading = size * 1.2, align = 'left', indent = 0, resource = 'F1' } = options;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word;
    if (line && textWidth(longer, size) > width - (lines.length === 0 ? indent : 0)) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  lines.push(line);
  let { y } = options;
  const parts = lines.map((content, i) => {
    const start = i === 0 ? indent : 0;
    const free = width - start - textWidth(content, size);
    const spaces = content.split(' ').length - 1;
    const wordSpacing = align === 'justify' && i < lines.length - 1 && spaces ? free / spaces : 0;
    const left = x + start + (align === 'center' ? free / 2 : align === 'right' ? free : 0);
    const part = `BT /${resource} ${size} Tf ${wordSpacing.toFixed(4)} Tw ${left.toFixed(3)} ${y.toFixed(3)} Td (${content.replace(/([()\\])/g, '\\$1')}) Tj ET`;
    y -= leading;
    return part;
  });
  return { content: parts.join('\n'), lines, y };
}

export const LOREM =
  'The quick brown fox jumps over the lazy dog while seven wizards watch from the hill and count every step it takes. ' +
  'Nobody in the village believed them when they came back, so they wrote it down and kept the paper in a wooden box under the stairs.';
