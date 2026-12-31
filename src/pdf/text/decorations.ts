/** Underlines and strikethroughs of a text that has been laid out. */
import type { AddedText, DecorationInfo, StyleInfo } from './model';
import type { Placement } from './reflow';

export interface DecorationSpan {
  line: DecorationInfo;
  style: StyleInfo;
  s0: number;
  s1: number;
  t: number;
}

/** One line for each stretch of a line of text that has the same. */
export function decorationsOf({ chars, styles }: Pick<AddedText, 'chars' | 'styles'>, placement: Placement): DecorationSpan[] {
  const spans: DecorationSpan[] = [];
  for (const line of placement.lines) {
    let end = line.to;
    while (end > line.from && !chars[end - 1]!.text.trim()) end--;
    for (const kind of ['underline', 'strike'] as const) {
      let open: DecorationSpan | undefined;
      for (let i = line.from; i < end; i++) {
        const style = styles[chars[i]!.style]!;
        const own = style[kind];
        const s1 = placement.s[i]! + placement.width[i]!;
        if (own && open && open.line.offset === own.offset && open.line.thickness === own.thickness && open.line.color === own.color && open.style.opacity === style.opacity) open.s1 = s1;
        else if (own) spans.push((open = { line: own, style, s0: placement.s[i]!, s1, t: line.t }));
        else open = undefined;
      }
    }
  }
  return spans;
}
