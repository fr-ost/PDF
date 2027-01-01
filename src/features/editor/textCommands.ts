/** Changes of the look of letters, for the buttons and, while someone is typing, for the keyboard. */
import type { StyleInfo } from '../../pdf/text/model';
import type { Editor } from './editor';
import { isBold, isItalic, withFace } from './fontChoice';
import { withLine, withSize, type LineKind } from './looks';

const isRaised = ({ rise, size }: StyleInfo): boolean => Math.abs(rise) > 0.05 * size;

/** The sizes of some letters. Raised and lowered ones, such as the number of a note, are small on purpose and do not count. */
export function sizesOf(looks: readonly StyleInfo[]): number[] {
  const onLine = looks.filter((style) => !isRaised(style));
  return (onLine.length ? onLine : looks).map(({ size }) => size);
}

/** Gives letters another size. Raised and lowered ones stay smaller than the others. */
export function changeSize(editor: Editor, change: (size: number) => number): void {
  const usual = Math.max(...sizesOf(editor.looks()));
  editor.format((style) => withSize(style, isRaised(style) ? (style.size * change(usual)) / usual : change(style.size)));
}

export function toggleFace(editor: Editor, face: 'bold' | 'italic', isTyping = false): void {
  const fonts = editor.fonts();
  const has = face === 'bold' ? isBold : isItalic;
  const isOn = editor.looks(isTyping).every((style) => has(style, fonts));
  const sample = editor.sample();
  editor.format((style) => withFace(style, fonts, sample, { [face]: !isOn }), isTyping);
}

export function toggleLine(editor: Editor, line: LineKind, isTyping = false): void {
  const isOn = editor.looks(isTyping).every((style) => style[line] !== undefined);
  editor.format((style) => withLine(style, line, !isOn), isTyping);
}
