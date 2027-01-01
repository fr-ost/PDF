/** Turns what the engine knows about a page's text into plain data for the editor. */
import type { Box } from '../engines/geometry';
import { boxOfMatrix, intersect, type ImageDraw, type PageContent } from './content';
import { wordGap, type Decoration, type StyledChar, type TextBlock } from './layout';
import { isSpace, median } from './lines';
import type { BlockInfo, CharInfo, DecorationInfo, ImageInfo, LineInfo, StyleInfo } from './model';

export function describeBlock(block: TextBlock): BlockInfo {
  const chars: CharInfo[] = [];
  const sources = sourcesOf(block);
  const lines = block.lines.map((line, i): LineInfo => {
    const from = chars.length;
    for (const char of sources[i]!) {
      if (char) chars.push({ text: char.text, s: char.s, width: char.width, style: char.style, ...(char.gap && { kind: 'gap' as const }) });
      else {
        const last = line.chars.at(-1);
        const s = last ? last.s + last.width : line.s1;
        chars.push({ text: line.end === 'break' ? '\n' : ' ', s, width: 0, style: last?.style ?? chars.at(-1)?.style ?? 0, kind: line.end === 'break' ? 'break' : 'wrap' });
      }
    }
    return { t: line.t, s0: line.s0, s1: line.s1, from, to: chars.length, end: line.end };
  });
  return {
    id: block.id,
    cos: block.frame.cos,
    sin: block.frame.sin,
    align: block.align,
    left: block.left,
    right: block.right,
    open: !block.hasColumn,
    ...(block.box && { box: block.box }),
    leading: block.leading,
    lines,
    chars,
    styles: block.styles.map(describeStyle),
    space: usualSpace(block),
    editable: !block.vertical && !block.rtl,
  };
}

/** What each character of a described block is on the page, line by line; undefined for the space or line end that the end of a line stands for. */
export const sourcesOf = (block: TextBlock): (StyledChar | undefined)[][] =>
  block.lines.map(({ chars, end }, i) => ((end === 'wrap' ? !isSpace(chars.at(-1)!) : end === 'break' && i < block.lines.length - 1) ? [...chars, undefined] : chars));

function describeStyle(style: TextBlock['styles'][number]): StyleInfo {
  const { state, tm } = style.show;
  const { ctm } = state;
  const [a, b, c, d] = [tm[0] * ctm[0] + tm[1] * ctm[2], tm[0] * ctm[1] + tm[1] * ctm[3], tm[2] * ctm[0] + tm[3] * ctm[2], tm[2] * ctm[1] + tm[3] * ctm[3]];
  const across = Math.hypot(a, b) || 1;
  const height = Math.abs(a * d - b * c) / across || 1;
  const decoration = (line: Decoration): DecorationInfo => ({ offset: line.offset, thickness: line.thickness, color: line.css });
  return {
    font: style.font.key,
    size: style.size,
    color: style.fill.css,
    opacity: style.opacity,
    rise: style.rise,
    spacing: style.spacing,
    stretch: (state.scale * across) / height,
    slant: (a * c + b * d) / across / height,
    ...(style.heavy && { heavy: true }),
    ...(style.underline && { underline: decoration(style.underline) }),
    ...(style.strike && { strike: decoration(style.strike) }),
  };
}

/** The width of a space when nothing stretches it, in ems. */
function usualSpace(block: TextBlock): number {
  const isStretched = block.align === 'justify' || block.lines.length === 2;
  const lines = isStretched ? block.lines.slice(-1) : block.lines;
  const gaps = lines.filter(({ chars }) => chars.length).map((line) => wordGap(line) / line.chars[0]!.size).filter((gap) => gap > 0);
  const own = block.styles[0]!.font.spaceWidth;
  if (isStretched && own !== undefined && own > 0.1) return own;
  return gaps.length ? median(gaps) : (own ?? 0.27);
}

export const imageId = (image: ImageDraw): string => `i${image.order}`;

/** The part of the page where a picture can be seen. */
export const visibleBox = ({ matrix, state }: ImageDraw): Box => intersect(state.clip?.box, boxOfMatrix(matrix));

/** The pictures of a page that can be seen, in the order they are drawn. */
export const describeImages = (content: PageContent): ImageInfo[] =>
  content.images.flatMap((image) => {
    const box = visibleBox(image);
    if (image.hidden || box[2] - box[0] <= 0 || box[3] - box[1] <= 0) return [];
    return [{ id: imageId(image), matrix: image.matrix, box, width: image.pixelWidth, height: image.pixelHeight, opacity: image.state.fillAlpha }];
  });
