/** Switches for the look of letters, for the buttons and the keyboard. */
import type { Editor } from './editor';
import { isBold, isItalic, withFace } from './fontChoice';
import { withLine, type LineKind } from './looks';

export function toggleFace(editor: Editor, face: 'bold' | 'italic'): void {
  const fonts = editor.fonts();
  const has = face === 'bold' ? isBold : isItalic;
  const isOn = editor.looks().every((style) => has(style, fonts));
  const sample = editor.sample();
  editor.format((style) => withFace(style, fonts, sample, { [face]: !isOn }));
}

export function toggleLine(editor: Editor, line: LineKind): void {
  const isOn = editor.looks().every((style) => style[line] !== undefined);
  editor.format((style) => withLine(style, line, !isOn));
}
