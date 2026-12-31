/** Turns what the engine knows about a page's text into plain data for the editor. */
import { wordGap, type Decoration, type TextBlock } from './layout';
import { isSpace, median } from './lines';
import type { BlockInfo, CharInfo, DecorationInfo, LineInfo, StyleInfo } from './model';

export function describeBlock(block: TextBlock): BlockInfo {
  const chars: CharInfo[] = [];
  const lines = block.lines.map((line): LineInfo => {
    const from = chars.length;
    for (const { text, s, width, style, gap } of line.chars) chars.push({ text, s, width, style, ...(gap && { kind: 'gap' as const }) });
    const last = line.chars.at(-1)!;
    if (line.end === 'wrap' && !isSpace(last)) chars.push({ text: ' ', s: last.s + last.width, width: 0, style: last.style, kind: 'wrap' });
    return { t: line.t, s0: line.s0, s1: line.s1, from, to: chars.length, end: line.end };
  });
  const isSingle = lines.length === 1;
  return {
    id: block.id,
    cos: block.frame.cos,
    sin: block.frame.sin,
    align: block.align,
    left: block.left,
    right: block.right,
    open: isSingle && !block.hasColumn,
    leading: block.leading,
    lines,
    chars,
    styles: block.styles.map(describeStyle),
    space: usualSpace(block),
    editable: !block.vertical && !block.rtl,
  };
}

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
    ...(style.underline && { underline: decoration(style.underline) }),
    ...(style.strike && { strike: decoration(style.strike) }),
  };
}

/** The width of a space when nothing stretches it, in ems. */
function usualSpace(block: TextBlock): number {
  const isStretched = block.align === 'justify' || block.lines.length === 2;
  const lines = isStretched ? block.lines.slice(-1) : block.lines;
  const gaps = lines.map((line) => wordGap(line) / line.chars[0]!.size).filter((gap) => gap > 0);
  const own = block.styles[0]!.font.spaceWidth;
  if (isStretched && own !== undefined && own > 0.1) return own;
  return gaps.length ? median(gaps) : (own ?? 0.27);
}
