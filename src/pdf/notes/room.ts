/**
 * How text boxes grow with their text. The editor shows their edges there while
 * someone works with them, and the engine writes the same ones into the file.
 */
import type { Box } from '../engines/geometry';
import { invertMatrix, transformBox, type Matrix } from '../matrix';
import type { BlockEdit, BlockInfo } from '../text/model';
import { SOFT_HYPHEN, type Placement } from '../text/reflow';

/** How far letters reach above and below their line, in ems. */
const [ABOVE, BELOW] = [0.9, 0.22];
/** Letters that go further beyond the edge than this, in ems, were cut off. */
const OVERHANG = 0.25;
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** The edges around a text that has changed: they go with its column, and make room for what does not fit any more. */
export function roomFor(block: BlockInfo, box: Box, edit: BlockEdit, placement: Placement): Box {
  const { cos, sin, chars, lines, styles } = block;
  const isStraight = Math.abs(cos * sin) < 1e-6;
  const line: Matrix = [cos, sin, -sin, cos, 0, 0];
  // Edges that run along the lines are measured there, all others on the page.
  const [fromPage, fromLine] = isStraight ? [invertMatrix(line)!, IDENTITY] : [IDENTITY, line];
  const edges = transformBox(box, fromPage);
  const before = extentOf(block, { s: chars.map(({ s }) => s), width: chars.map(({ width }) => width), lines }, fromLine) ?? edges;
  const now = extentOf(edit, placement, fromLine) ?? before;
  const em = Math.max(...styles.map(({ size }) => size));
  const room = edges.map((edge, i) => (i < 2 ? before[i]! - edge : edge - before[i]!));
  const column = isStraight ? [edit.left === undefined ? undefined : edit.left - block.left, undefined, edit.right === undefined ? undefined : edit.right - block.right] : [];
  const after = edges.map((edge, i) => {
    if (column[i] !== undefined) return edge + column[i];
    // As much room as there was, but not more than on the other side.
    const margin = room[i]! < -OVERHANG * em ? 0 : Math.min(room[i]!, Math.max(0, room[(i + 2) % 4]!));
    return i < 2 ? Math.min(edge, now[i]! - margin) : Math.max(edge, now[i]! + margin);
  }) as Box;
  return transformBox(after, invertMatrix(fromPage)!);
}

/** The box around all letters of a text. Undefined if there are none. */
function extentOf({ chars, styles }: Pick<BlockEdit, 'chars' | 'styles'>, { s, width, lines }: Placement, toBox: Matrix): Box | undefined {
  const extent: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { from, to, t } of lines) {
    for (let i = from; i < to; i++) {
      const { text, style } = chars[i]!;
      if (!text.trim() || text === SOFT_HYPHEN) continue;
      const { size, rise } = styles[style]!;
      extent[0] = Math.min(extent[0], s[i]!);
      extent[1] = Math.min(extent[1], t + rise - BELOW * size);
      extent[2] = Math.max(extent[2], s[i]! + width[i]!);
      extent[3] = Math.max(extent[3], t + rise + ABOVE * size);
    }
  }
  return extent[0] <= extent[2] ? transformBox(extent, toBox) : undefined;
}
