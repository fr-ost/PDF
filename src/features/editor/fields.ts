/** Form fields on the page: where they are, what stands in them, and what that is written with. */
import { expectation, formatAnswer, storedNumber } from '../../pdf/forms/formats';
import { isRightToLeft, type AnswerFont } from '../../pdf/forms/layout';
import type { Answers, FieldLook, FieldValue, FieldWidget, FormField } from '../../pdf/forms/model';
import { applyMatrix, type Matrix } from '../../pdf/matrix';
import type { FontBook, PageFonts } from '../../pdf/text/metrics';
import { UNKNOWN_WIDTH } from '../../pdf/text/reflow';
import { isEqual } from '../../utils/isEqual';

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

/** What the picture of a page shows of its form. */
export interface ShownAnswers {
  fields: Answers;
  /** Whether it is the page with changes. Only there the fields are drawn that the form leaves to other apps. */
  isChanged: boolean;
}

export function isInPicture({ field, isUndrawn }: FieldWidget, answer: FieldValue, picture: ShownAnswers | undefined): boolean {
  if (!picture || (isUndrawn && !picture.isChanged)) return false;
  return isEqual(Object.hasOwn(picture.fields, field.name) ? picture.fields[field.name] : field.value, answer);
}

/** What a control for writing shows. */
export function textIn({ kind, options, format }: FormField, [text = '']: FieldValue): string {
  if (format?.kind === 'number' && format.point === ',') return storedNumber(text)?.replace('.', ',') ?? text;
  return (kind === 'choice' && options?.find(({ value }) => value === text)?.label) || text;
}

/** The answer that someone gives with a text. */
export function answerOf({ kind, options, format }: FormField, text: string): FieldValue {
  if (!text) return [];
  // Forms count with numbers that have no separators.
  if (format?.kind === 'number') return [storedNumber(text, format) ?? text];
  return [(kind === 'choice' && options?.find(({ label }) => label === text)?.value) || text];
}

/** What the form expects, if the answer is something else. */
export const unmetExpectation = ({ format }: FormField, [text]: FieldValue): string | undefined => (format && text && formatAnswer(format, text) === undefined ? expectation(format) : undefined);

/** What the form says about a field. Many only have names that are not meant for people. */
export const descriptionOf = ({ name, label }: FormField): string | undefined => (name.endsWith(label) ? undefined : label);

/** Names for the browser, which lets only one button with the same name be chosen. Buttons that stand for the same answer are chosen together. */
export function radioGroups(widgets: readonly FieldWidget[], page: number): string[] {
  const seen = new Map<string, number>();
  return widgets.map(({ field, state }) => {
    const key = `${field.name}\n${state}`;
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return `field ${page} ${count} ${field.name}`;
  });
}

/** The fonts that a field is written with: the one of the form, if it has one, and those that come with the extension. */
function fontsOf(book: FontBook, { font, own }: FieldLook): { id: string; fonts: PageFonts } {
  return own !== undefined && book.get(own) ? { id: own, fonts: book.page([own]) } : { id: font, fonts: book.page([]) };
}

/** The same measures that the engine takes. */
export function answerFont(book: FontBook, look: FieldLook): AnswerFont {
  const { id, fonts } = fontsOf(book, look);
  const { ascent = 0.9, descent = -0.2 } = book.get(look.font) ?? {};
  return { width: (text) => [...text].reduce((sum, letter) => sum + (fonts.measure(id, letter) ?? UNKNOWN_WIDTH), 0), ascent, descent };
}

/** The letters of a text that will be in the form, but not in its picture. */
export function missingLetters(book: FontBook, look: FieldLook, text: string): string[] {
  const { id, fonts } = fontsOf(book, look);
  return [...new Set(text)].filter((letter) => letter.trim() !== '' && (isRightToLeft(letter) || !fonts.writer(id, letter)));
}
