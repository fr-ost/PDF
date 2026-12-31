/**
 * Texts as they look at a given moment, those of the document and added ones
 * alike: which letters stand where on the displayed page and which font draws
 * them. The text field, the caret and the picture of the page all use this.
 */
import type { TextObject } from '../../pdf/engines/annotations';
import { multiplyMatrix, type Matrix } from '../../pdf/matrix';
import { layoutAdded } from '../../pdf/text/addedText';
import { decorationsOf as decorate, type DecorationSpan } from '../../pdf/text/decorations';
import type { FontBook, PageFonts } from '../../pdf/text/metrics';
import type { Align, BlockChange, BlockInfo, PageText, StyleInfo } from '../../pdf/text/model';
import { SOFT_HYPHEN, reflow, type Placement } from '../../pdf/text/reflow';
import { TextLayout } from './textLayout';
import type { StyledText } from './typing';

/** A page of the open document, as far as the editor has to know it. */
export interface PageModel {
  index: number;
  /** Size of the displayed page in points. */
  width: number;
  height: number;
  /** From the page's own coordinates to the displayed page: points from its top left corner, downwards. */
  toView: Matrix;
  text: PageText;
  fonts: PageFonts;
  /** The page can be shown and added to, but what is on it could not be read. */
  isUnreadable?: boolean;
}

export interface ShownText {
  text: StyledText;
  placement: Placement;
  layout: TextLayout;
  align: Align;
  /** The column that the text is set in. */
  column: { s0: number; s1: number };
  /** From the text's own coordinates (`s` along the lines, `t` upwards) to the displayed page. */
  matrix: Matrix;
  fonts: PageFonts;
}

const originals = new WeakMap<BlockInfo, StyledText>();

/** The characters and styles of a block before anything was changed. */
export function originalText(block: BlockInfo): StyledText {
  let text = originals.get(block);
  if (!text) originals.set(block, (text = { chars: block.chars.map(({ text, style }, from) => ({ text, style, from })), styles: block.styles }));
  return text;
}

const extentOf = (fonts: PageFonts) => (id: string) => fonts.book.get(id) ?? { ascent: 0.9, descent: -0.22 };

export function showBlock(page: PageModel, block: BlockInfo, change?: BlockChange): ShownText {
  const { fonts, toView } = page;
  const { edit, dx = 0, dy = 0 } = change ?? {};
  const text = edit ?? originalText(block);
  const placement = reflow(block, text, fonts.measure, page.text.box);
  const layout = new TextLayout(text, placement, extentOf(fonts));
  const { s0, s1 } = layout.frame;
  return {
    text,
    placement,
    layout,
    align: edit?.align ?? block.align,
    column: { s0: Math.min(s0, edit?.left ?? (block.open ? s0 : block.left)), s1: Math.max(s1, edit?.right ?? (block.open ? s1 : block.right)) },
    matrix: multiplyMatrix([block.cos, block.sin, -block.sin, block.cos, dx, dy], toView),
    fonts,
  };
}

export function showAdded(object: TextObject, fonts: PageFonts): ShownText {
  const { placement, width, ascent } = layoutAdded(object, { measure: fonts.measure, extent: extentOf(fonts) });
  return {
    text: object,
    placement,
    layout: new TextLayout(object, placement, extentOf(fonts)),
    align: object.align,
    column: { s0: 0, s1: width },
    matrix: [1, 0, 0, -1, object.x, object.y + ascent],
    fonts,
  };
}

/** Letters that follow each other on a line and look the same. */
export interface TextRun {
  style: StyleInfo;
  /** The font that has the letters: that of the style or a substitute. None when no font has them. */
  font: string | undefined;
  /** Height of the baseline. */
  t: number;
  letters: { text: string; s: number }[];
}

export function runsOf({ text: { chars, styles }, placement, fonts }: ShownText): TextRun[] {
  const runs: TextRun[] = [];
  for (const line of placement.lines) {
    let last: TextRun | undefined;
    for (let i = line.from; i < line.to; i++) {
      const char = chars[i]!;
      const isDivider = char.text === SOFT_HYPHEN;
      if (!char.text.trim() || (isDivider && !(i === line.to - 1 && line.end === 'hyphen'))) continue;
      const text = isDivider ? '-' : char.text;
      const style = styles[char.style]!;
      const font = fonts.writer(style.font, text)?.id;
      if (last?.style !== style || last.font !== font) runs.push((last = { style, font, t: line.t + style.rise, letters: [] }));
      last.letters.push({ text, s: placement.s[i]! });
    }
  }
  return runs;
}

/** Letters of a run that can be drawn as one string, because each begins where the one before it ends. */
export function segmentsOf({ style, font, letters }: TextRun, book: FontBook): { text: string; s: number }[] {
  const info = font === undefined ? undefined : book.get(font);
  const segments: { text: string; s: number }[] = [];
  let end = Number.NaN;
  for (const { text, s } of letters) {
    if (Math.abs(s - end) < 0.01) segments.at(-1)!.text += text;
    else segments.push({ text, s });
    end = s + ((info && book.width(info, text)) ?? Number.NaN) * style.size * style.stretch + style.spacing;
  }
  return segments;
}

export const decorationsOf = ({ text, placement }: ShownText): DecorationSpan[] => decorate(text, placement);
