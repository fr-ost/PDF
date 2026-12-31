/** Changes of a text's look. Lines and distances that belong to the letters follow them. */
import type { DecorationInfo, StyleInfo } from '../../pdf/text/model';

export type Look = Partial<StyleInfo>;
export type LineKind = 'underline' | 'strike';

/** Where the lines are and how thick, in ems. */
const LINES: Record<LineKind, { offset: number; thickness: number }> = {
  underline: { offset: -0.11, thickness: 0.05 },
  strike: { offset: 0.27, thickness: 0.05 },
};

export function withSize(style: StyleInfo, size: number): Look {
  const k = size / style.size;
  const line = (own: DecorationInfo | undefined): DecorationInfo | undefined => own && { ...own, offset: own.offset * k, thickness: own.thickness * k };
  return { size, rise: style.rise * k, spacing: style.spacing * k, underline: line(style.underline), strike: line(style.strike) };
}

export function withColor(style: StyleInfo, color: string): Look {
  const line = (own: DecorationInfo | undefined): DecorationInfo | undefined => (own?.color === style.color ? { ...own, color } : own);
  return { color, underline: line(style.underline), strike: line(style.strike) };
}

export function withLine({ size, color }: StyleInfo, kind: LineKind, isOn: boolean): Look {
  const { offset, thickness } = LINES[kind];
  return { [kind]: isOn ? { offset: offset * size, thickness: thickness * size, color } : undefined };
}
