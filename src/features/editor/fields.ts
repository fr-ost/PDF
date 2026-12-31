/** Form fields on the page: where they are, and what their answers are written with. */
import { isRightToLeft } from '../../pdf/forms/layout';
import type { FieldLook, FieldWidget } from '../../pdf/forms/model';
import { applyMatrix, type Matrix } from '../../pdf/matrix';
import type { FontBook, PageFonts } from '../../pdf/text/metrics';

/** A field on the displayed page, in points. */
export interface FieldPlace {
  /** Its middle. */
  x: number;
  y: number;
  /** Its size for someone who reads what is written in it. */
  width: number;
  height: number;
  /** How far it is turned, clockwise. */
  angle: number;
}

export function placeOf({ box: [x0, y0, x1, y1], turn }: FieldWidget, toView: Matrix): FieldPlace {
  const [x, y] = applyMatrix(toView, (x0 + x1) / 2, (y0 + y1) / 2);
  const [dx, dy] = ({ 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] } as const)[turn];
  const direction = Math.atan2(toView[1] * dx + toView[3] * dy, toView[0] * dx + toView[2] * dy);
  const [width, height] = dy === 0 ? [x1 - x0, y1 - y0] : [y1 - y0, x1 - x0];
  return { x, y, width, height, angle: ((Math.round(direction / (Math.PI / 2)) * 90) + 360) % 360 };
}

/** The fonts that a field is written with: the one of the form, if it has one, and those that come with the extension. */
export function fontsOf(book: FontBook, { font, own }: FieldLook): { id: string; fonts: PageFonts } {
  return own !== undefined && book.get(own) ? { id: own, fonts: book.page([own]) } : { id: font, fonts: book.page([]) };
}

/** The letters of a text that will be in the form, but not in its picture. */
export function missingLetters(book: FontBook, look: FieldLook, text: string): string[] {
  const { id, fonts } = fontsOf(book, look);
  return [...new Set(text)].filter((letter) => letter.trim() !== '' && (isRightToLeft(letter) || !fonts.writer(id, letter)));
}
