/**
 * Text that was not in the document before. It is laid out like the text of the
 * document, as a block that starts out empty, so that both are edited, wrapped
 * and written in the same way.
 */
import type { AddedText, BlockInfo } from './model';
import { UNKNOWN_WIDTH, reflow, type Measure, type Placement } from './reflow';

/** Distance of the baselines, in ems. */
export const LINE_SPACING = 1.2;
/** Wider than any page. */
const ENDLESS = 1e6;

export interface AddedLayout {
  block: BlockInfo;
  placement: Placement;
  /** Size of the text: from the top of the first line to the bottom of the last one. */
  width: number;
  height: number;
  /** From the top of the text to its first baseline. */
  ascent: number;
}

/** What is known about the fonts of the text. */
export interface TextMetrics {
  measure: Measure;
  /** How far the letters reach above and below (negative) the baseline, in ems. */
  extent: (font: string) => { ascent: number; descent: number };
}

export function layoutAdded(text: AddedText, { measure, extent }: TextMetrics): AddedLayout {
  const { chars, styles, align, width } = text;
  const first = styles[0]!;
  const block: BlockInfo = {
    id: '', cos: 1, sin: 0, align, left: 0, right: width ?? ENDLESS, open: false, leading: first.size * LINE_SPACING,
    lines: [{ t: 0, s0: 0, s1: 0, from: 0, to: 0, end: 'break' }], chars: [], styles: [first], space: measure(first.font, ' ') ?? UNKNOWN_WIDTH, editable: true,
  };
  const place = (as: BlockInfo): Placement => reflow(as, { chars, styles }, measure, [0, 0, 0, 0]);
  const longest = (placement: Placement): number => Math.max(...placement.lines.map((line) => line.s1));
  if (width === undefined && align !== 'left') {
    // The longest line decides where the others are.
    block.right = longest(place({ ...block, align: 'left' }));
  }
  const placement = place(block);
  const reach = (line: Placement['lines'][number] | undefined): { up: number; down: number } => {
    let [up, down] = [0, 0];
    const used = line && line.to > line.from ? new Set(chars.slice(line.from, line.to).map((char) => char.style)) : [0];
    for (const index of used) {
      const { font, size } = styles[index]!;
      const { ascent, descent } = extent(font);
      [up, down] = [Math.max(up, ascent * size), Math.min(down, descent * size)];
    }
    return { up, down };
  };
  const [top, bottom] = [placement.lines[0], placement.lines.at(-1)];
  const { up } = reach(top);
  return { block, placement, width: width ?? longest(placement), height: up - bottom!.t - reach(bottom).down, ascent: up };
}
