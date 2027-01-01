import type { LetterPicture } from '../pdf/stampText';
import type { FontFamily } from '../pdf/winAnsi';
import { cssFont } from './measureText';

export interface DrawnLetters extends LetterPicture {
  /** The picture, to show it. */
  url: string;
}

export interface LetterStyle {
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  color: string;
}

/** Pixels per point: 300 in an inch. */
const SHARPNESS = 300 / 72;
/** Width and height in pixels. Larger canvases take long, or fail. */
const LARGEST = 8000;
/** Room around the letters for their soft edges. */
const EDGE = 2;

/** Distance between lines, in ems. Letters that reach further get more. */
const LINE_HEIGHT = 1.25;

const words = new Intl.Segmenter(undefined, { granularity: 'word' });
/** Brackets and quotation marks that belong to what follows. */
const OPENING = /^[\p{Ps}\p{Pi}]$/u;

/** Divides a text between words, also in scripts that have no spaces, so that its lines are not longer than the room for them. */
export function breakLines(text: string, widthOf: (line: string) => number, room: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    /** Words with the signs and spaces that belong to them. */
    const units = [''];
    let isOpening = false;
    for (const { segment, isWordLike } of words.segment(paragraph)) {
      if (!isOpening && (isWordLike || OPENING.test(segment))) units.push(segment);
      else units[units.length - 1] += segment;
      isOpening = OPENING.test(segment);
    }
    const lines = [''];
    for (const unit of units) {
      const line = lines.at(-1)!;
      if (line.trim() && widthOf((line + unit).trimEnd()) > room) lines.push(unit);
      else lines[lines.length - 1] = line + unit;
    }
    return lines.map((line) => line.trimEnd());
  });
}

/** Draws a text with the fonts of this computer. Size and room, the length of its lines, are in points. */
export function drawLetters(text: string, { font, bold, italic, color }: LetterStyle, size: number, room = Infinity): DrawnLetters {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const isRightToLeft = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(text);
  const prepare = (em: number): void => {
    context.font = `${italic ? 'italic ' : ''}${bold ? '700 ' : '400 '}${em}px ${cssFont(font)}`;
    context.textAlign = 'left';
    context.direction = isRightToLeft ? 'rtl' : 'ltr';
    context.fillStyle = color;
  };
  /** The lines as they are at a font size, each seen from the start of the first one's baseline. */
  const layOut = (em: number, lines: readonly string[]) => {
    prepare(em);
    const all = lines.map((line) => ({ line, box: context.measureText(line) }));
    const advance = Math.max(...all.map(({ box }) => box.width));
    const [up, down] = [Math.max(...all.map(({ box }) => box.actualBoundingBoxAscent)), Math.max(...all.map(({ box }) => box.actualBoundingBoxDescent))];
    const distance = Math.max(LINE_HEIGHT * em, 1.05 * (up + down));
    const placed = all.map(({ line, box }, i) => ({ line, box, x: isRightToLeft ? advance - box.width : 0, y: i * distance }));
    return {
      advance,
      placed,
      left: Math.max(0, ...placed.map(({ box, x }) => box.actualBoundingBoxLeft - x)),
      right: Math.max(advance, ...placed.map(({ box, x }) => x + box.actualBoundingBoxRight)),
      up: Math.max(0, ...placed.map(({ box, y }) => box.actualBoundingBoxAscent - y)),
      down: Math.max(0, ...placed.map(({ box, y }) => y + box.actualBoundingBoxDescent)),
    };
  };
  prepare(100);
  const lines = breakLines(text, (line) => context.measureText(line).width, (100 * room) / size);
  const trial = layOut(100, lines);
  const em = Math.min(Math.max(96, size * SHARPNESS), (100 * LARGEST) / Math.max(100, trial.left + trial.right, trial.up + trial.down));
  const { advance, placed, ...reach } = layOut(em, lines);
  const [left, right, up, down] = [reach.left, reach.right, reach.up, reach.down].map((v) => Math.ceil(v) + EDGE) as [number, number, number, number];
  canvas.width = left + right;
  canvas.height = up + down;
  // A canvas forgets everything when its size is set.
  prepare(em);
  for (const { line, x, y } of placed) context.fillText(line, left + x, up + y);
  const url = canvas.toDataURL('image/png');
  return {
    url,
    bytes: Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (char) => char.charCodeAt(0)),
    advance: advance / em,
    left: -left / em,
    width: canvas.width / em,
    height: canvas.height / em,
    depth: down / em,
  };
}
