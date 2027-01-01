/**
 * Where a page draws each of its characters. The text content of PDF.js only
 * tells where a whole run starts and how long it is. Letters differ in width,
 * so the place of a word in its run has to come from the drawing instructions.
 */
import type { OPS, PDFPageProxy } from 'pdfjs-dist';
import { multiply, type Matrix, type TextItemLike } from './redaction';

export type Operators = typeof OPS;

/** A character as the page draws it: a text item of its own, already in display space. */
export interface Glyph extends TextItemLike {
  /** Set if an annotation draws it, such as a stamp or a form field. */
  annotationId?: string;
}

/** An operator and its operands. */
type Step = [number, unknown[]];

interface Font {
  vertical?: boolean;
  fontMatrix?: number[];
}

/** One element of a shown text: a character, or a number that moves the next one. */
type Shown = number | { unicode?: string; width: number; isSpace?: boolean; vmetric?: number[] };

interface State {
  ctm: Matrix;
  textMatrix: Matrix;
  /** Start of the line and of the next character, in text space. */
  lineX: number;
  lineY: number;
  x: number;
  y: number;
  font?: Font;
  size: number;
  charSpacing: number;
  wordSpacing: number;
  scale: number;
  rise: number;
  leading: number;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** All characters that the page and its annotations draw, in drawing order. */
export async function pageGlyphs(page: PDFPageProxy, ops: Operators): Promise<Glyph[]> {
  const { fnArray, argsArray } = await page.getOperatorList({ intent: 'any' });
  const steps = fnArray.map((op, i): Step => [op, (argsArray[i] as unknown[] | null) ?? []]);
  const fonts = new Map<string, Font>();
  for (const step of steps) {
    for (const [name] of fontChanges(step, ops)) {
      // Fonts arrive on their own way, possibly after the instructions.
      if (!fonts.has(name)) fonts.set(name, await new Promise<Font>((resolve) => page.commonObjs.get(name, resolve)));
    }
  }
  page.cleanup(); // Pictures came along with the instructions.
  return drawnGlyphs(steps, ops, fonts, page.getViewport({ scale: 1 }).transform as Matrix);
}

/** Name and size of the font that an instruction selects, directly or together with other settings. */
function fontChanges([op, args]: Step, ops: Operators): [string, number][] {
  if (op === ops.setFont) return [args as [string, number]];
  if (op !== ops.setGState) return [];
  return (args[0] as [string, [string, number]][]).filter(([key]) => key === 'Font').map(([, font]) => font);
}

function drawnGlyphs(steps: Step[], ops: Operators, fonts: Map<string, Font>, viewport: Matrix): Glyph[] {
  const glyphs: Glyph[] = [];
  const start = (ctm: Matrix): State => ({ ctm, textMatrix: IDENTITY, lineX: 0, lineY: 0, x: 0, y: 0, size: 0, charSpacing: 0, wordSpacing: 0, scale: 1, rise: 0, leading: 0 });
  const saved: State[] = [];
  let state = start(viewport);
  let annotationId: string | undefined;

  const setTextMatrix = (matrix: Matrix): void => {
    state.textMatrix = matrix;
    state.x = state.lineX = state.y = state.lineY = 0;
  };
  const moveText = (x: number, y: number): void => {
    state.x = state.lineX += x;
    state.y = state.lineY += y;
  };
  const showText = (shown: Shown[]): void => {
    const matrix = multiply(state.ctm, state.textMatrix);
    const { font, size, scale, rise } = state;
    const unit = size * (font?.fontMatrix?.[0] ?? 0.001);
    for (const glyph of shown) {
      let advance: number;
      if (typeof glyph === 'number') {
        advance = (-glyph / 1000) * size;
      } else {
        const length = (font?.vertical ? (glyph.vmetric?.[0] ?? -1000) : glyph.width) * unit;
        if (glyph.unicode) {
          glyphs.push({
            str: glyph.unicode,
            transform: multiply(matrix, [size * scale, 0, 0, size, state.x, state.y + rise]),
            width: Math.abs(length * scale) * Math.hypot(matrix[0], matrix[1]),
            height: Math.abs(length) * Math.hypot(matrix[2], matrix[3]),
            vertical: !!font?.vertical,
            annotationId,
          });
        }
        advance = length + state.charSpacing + (glyph.isSpace ? state.wordSpacing : 0);
      }
      if (font?.vertical) state.y += advance;
      else state.x += advance * scale;
    }
  };

  for (const step of steps) {
    const [op, args] = step;
    const [first, second] = args as [number, number];
    for (const [name, size] of fontChanges(step, ops)) {
      state.font = fonts.get(name);
      state.size = size;
    }
    switch (op) {
      case ops.save:
        saved.push({ ...state });
        break;
      case ops.paintFormXObjectBegin:
        saved.push({ ...state });
        if (args[0]) state.ctm = multiply(state.ctm, args[0] as Matrix);
        break;
      case ops.restore:
      case ops.paintFormXObjectEnd:
        state = saved.pop() ?? state;
        break;
      case ops.beginAnnotation:
        annotationId = args[0] as string;
        state = start(multiply(multiply(viewport, args[2] as Matrix), args[3] as Matrix));
        break;
      case ops.transform:
        state.ctm = multiply(state.ctm, args as Matrix);
        break;
      case ops.beginText:
        setTextMatrix(IDENTITY);
        break;
      case ops.setTextMatrix:
        setTextMatrix(args[0] as Matrix);
        break;
      case ops.moveText:
        moveText(first, second);
        break;
      case ops.setLeadingMoveText:
        state.leading = second;
        moveText(first, second);
        break;
      case ops.nextLine:
        moveText(0, state.leading);
        break;
      case ops.setLeading:
        state.leading = -first;
        break;
      case ops.setCharSpacing:
        state.charSpacing = first;
        break;
      case ops.setWordSpacing:
        state.wordSpacing = first;
        break;
      case ops.setHScale:
        state.scale = first / 100;
        break;
      case ops.setTextRise:
        state.rise = first;
        break;
      case ops.showText:
        showText(args[0] as Shown[]);
        break;
    }
  }
  return glyphs;
}
