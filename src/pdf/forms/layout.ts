/**
 * Where the letters of an answer go inside its field. The engine draws answers
 * with it, and the page shows what is being typed in the same size.
 */
import { formatAnswer, isBelowZero } from './formats';
import type { FieldLook, FieldValue, FormField } from './model';

/** Sizes in ems, `descent` is below zero. */
export interface AnswerFont {
  width: (text: string) => number;
  ascent: number;
  descent: number;
}

export interface AnswerLine {
  text: string;
  /** Start of the line and its baseline, from the lower left corner of the field. */
  x: number;
  y: number;
}

export interface AnswerLayout {
  size: number;
  lines: AnswerLine[];
  /** Areas of the options that are chosen in a list: left, bottom, width and height. */
  marked: [number, number, number, number][];
}

/** Distance of the baselines, in ems. */
export const LINE_HEIGHT = 1.15;
/** A single line is this much higher than its letters when it fills the field. The number is Acrobat's, and so are the next two. */
const LINE_ROOM = 1.348;
/** Size of text with several lines, unless that is too large. */
const USUAL_SIZE = 12;
const SMALLEST_SIZE = 4;

/** These letters have to be put in order and joined, which is left to other apps. */
export const isRightToLeft = (letter: string): boolean => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(letter);

/** Between the text and the edge of the field. */
export const insetOf = ({ border }: FieldLook): number => 2 * border;

/** The letters that are seen, which are not always those that were typed. */
export function shownText(field: FormField, value: FieldValue): string {
  const [text = ''] = value;
  if (field.kind === 'choice') return printed(field.options?.find((option) => option.value === text)?.label ?? text).replaceAll('\n', ' ');
  if (field.isPassword) return '*'.repeat([...text].length);
  const written = printed((field.format && formatAnswer(field.format, text)) ?? text);
  return field.isMultiline ? written : written.replaceAll('\n', ' ');
}

/** Forms can ask for red numbers below zero. */
export const isWrittenInRed = ({ format }: FormField, [text = '']: FieldValue): boolean => format?.kind === 'number' && !!format.isRed && isBelowZero(format, text);

/** Control characters have no letters. */
const printed = (text: string): string => text.replaceAll('\t', '    ').replace(/[^\P{Cc}\n]/gu, '');

/** The size of an answer in points. */
export function answerSize(field: FormField, look: FieldLook, width: number, height: number, text: string, font: AnswerFont): number {
  if (look.size > 0) return look.size;
  if (field.isList) return USUAL_SIZE;
  const inset = insetOf(look);
  if (field.isMultiline) {
    let size = USUAL_SIZE;
    while (size > SMALLEST_SIZE && wrap(text, (width - 2 * inset) / size, font).length * LINE_HEIGHT * size > height - 2 * inset) size -= 0.5;
    return size;
  }
  const [room, widest] = field.isComb ? [width / field.maxLength!, Math.max(...[...text].map(font.width))] : [width - 2 * inset, font.width(text)];
  const bySize = (height - 2 * look.border) / LINE_ROOM;
  return Math.max(SMALLEST_SIZE, Math.floor(Math.min(bySize, widest > 0 ? room / widest : bySize) * 100) / 100);
}

export function layoutAnswer(field: FormField, look: FieldLook, width: number, height: number, value: FieldValue, font: AnswerFont): AnswerLayout {
  const text = shownText(field, value);
  const size = answerSize(field, look, width, height, text, font);
  const inset = insetOf(look);
  const start = (line: string): number => inset + Math.max(0, width - 2 * inset - font.width(line) * size) * (look.align === 'left' ? 0 : look.align === 'right' ? 1 : 0.5);
  // The letters are in the middle of their line.
  const baseline = (middle: number): number => middle - ((font.ascent + font.descent) / 2) * size;
  const step = LINE_HEIGHT * size;

  if (field.isList) {
    const options = field.options ?? [];
    const room = (height - 2 * look.border) / step;
    const visible = Math.max(1, Math.floor(room));
    const chosen = options.findIndex((option) => value.includes(option.value));
    const from = chosen < visible ? 0 : Math.min(chosen, Math.max(0, options.length - visible));
    const rows = options.slice(from, from + Math.max(1, Math.ceil(room - 1e-6))).map((option, i) => ({ value: option.value, label: printed(option.label), bottom: height - look.border - (i + 1) * step }));
    return {
      size,
      lines: rows.map(({ label, bottom }) => ({ text: label, x: start(label), y: baseline(bottom + step / 2) })),
      marked: rows.filter((row) => value.includes(row.value)).map(({ bottom }) => [look.border, bottom, width - 2 * look.border, step]),
    };
  }
  if (!text) return { size, lines: [], marked: [] };
  if (field.isMultiline) {
    const lines = wrap(text, (width - 2 * inset) / size, font);
    return { size, lines: lines.map((line, i) => ({ text: line, x: start(line), y: baseline(height - inset - (i + 0.5) * step) })), marked: [] };
  }
  const y = baseline(height / 2);
  if (field.isComb) {
    const cells = field.maxLength!;
    const letters = [...text].slice(0, cells);
    const first = look.align === 'left' ? 0 : look.align === 'right' ? cells - letters.length : Math.floor((cells - letters.length) / 2);
    return { size, lines: letters.map((letter, i) => ({ text: letter, x: ((first + i + 0.5) * width) / cells - (font.width(letter) * size) / 2, y })), marked: [] };
  }
  return { size, lines: [{ text, x: start(text), y }], marked: [] };
}

/** Breaks text into lines that are not wider than `room` (in ems): between words, or within one that does not fit. */
function wrap(text: string, room: number, font: AnswerFont): string[] {
  const fits = (line: string): boolean => font.width(line) <= room + 1e-6;
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const word of paragraph.split(/(?<= )(?! )/)) {
      if (fits((line + word).trimEnd())) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = '';
      for (const letter of word) {
        if (line && !fits((line + letter).trimEnd())) {
          lines.push(line);
          line = '';
        }
        line += letter;
      }
    }
    return [...lines, line.trimEnd()];
  });
}
