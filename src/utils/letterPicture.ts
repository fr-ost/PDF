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
/** Larger canvases take long, or fail. */
const MAX_WIDTH = 8000;
/** Room around the letters for their soft edges. */
const EDGE = 2;

/** Draws a line of text with the fonts of this computer. `size` is the one it will have on paper, in points. */
export function drawLetters(text: string, { font, bold, italic, color }: LetterStyle, size: number): DrawnLetters {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const prepare = (em: number): void => {
    context.font = `${italic ? 'italic ' : ''}${bold ? '700 ' : '400 '}${em}px ${cssFont(font)}`;
    context.textAlign = 'left';
    context.direction = /^[^\p{L}]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(text) ? 'rtl' : 'ltr';
    context.fillStyle = color;
  };
  prepare(100);
  const em = Math.min(Math.max(96, size * SHARPNESS), (MAX_WIDTH * 100) / Math.max(100, context.measureText(text).width));
  prepare(em);
  const { width: advance, actualBoundingBoxLeft, actualBoundingBoxRight, actualBoundingBoxAscent, actualBoundingBoxDescent } = context.measureText(text);
  const left = Math.ceil(Math.max(0, actualBoundingBoxLeft)) + EDGE;
  const up = Math.ceil(Math.max(0, actualBoundingBoxAscent)) + EDGE;
  const down = Math.ceil(Math.max(0, actualBoundingBoxDescent)) + EDGE;
  canvas.width = left + Math.ceil(Math.max(advance, actualBoundingBoxRight)) + EDGE;
  canvas.height = up + down;
  // A canvas forgets everything when its size is set.
  prepare(em);
  context.fillText(text, left, up);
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
