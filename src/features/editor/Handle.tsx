/** A point that changes the size of what is selected. */
import type { Grip } from './editor';

type Point = readonly [x: number, y: number];

/** Which way the mouse pointer shows for a corner, seen from the middle. */
export const cornerCursor = ([x, y]: Point, [mx, my]: Point): string => ((x - mx) * (y - my) > 0 ? 'nwse-resize' : 'nesw-resize');

export function Handle({ at: [x, y], px, grip, cursor }: { at: Point; px: number; grip: Grip; cursor: string }) {
  return (
    <>
      <circle cx={x} cy={y} r={4.5 * px} className="page-handle" />
      <circle cx={x} cy={y} r={10 * px} fill="transparent" data-grip={grip} style={{ cursor, touchAction: 'none' }} />
    </>
  );
}
