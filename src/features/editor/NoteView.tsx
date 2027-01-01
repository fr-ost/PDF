/** Comments, markings, stamps and links of other apps: where they can be taken hold of, and the frame of a selected one. */
import type { Area } from '../../pdf/engines/annotations';
import type { NoteInfo } from '../../pdf/notes/model';
import { cn } from '../../utils/cn';
import { Handle, cornerCursor } from './Handle';
import { gistOf } from './noteKinds';
import { cornersOfArea } from './objects';

/** Longest hint that appears next to the pointer. */
const LONGEST = 200;

const pairs = (line: readonly number[]): string => Array.from({ length: line.length >> 1 }, (_, i) => `${line[2 * i]},${line[2 * i + 1]}`).join(' ');

export function NoteView({ note, itemKey, reach, isSelected }: {
  note: NoteInfo;
  itemKey: string;
  /** How close to a line the pointer has to be, in points. */
  reach: number;
  isSelected: boolean;
}) {
  const { kind, grip, box, shape: { areas = [], lines = [] }, isIcon } = note;
  const gist = gistOf(note);
  return (
    <g data-item={itemKey} data-testid="page-note" data-kind={kind} className={cn('page-note', kind === 'link' && 'is-link', grip === 'none' ? 'is-bound' : isSelected && 'is-selected')}>
      {gist ? <title>{gist.length > LONGEST ? `${gist.slice(0, LONGEST)}…` : gist}</title> : null}
      {isIcon ? <NoteIcon box={box} isFile={kind === 'file'} /> : null}
      {areas.map(({ x, y, w, h }, i) => <rect key={i} x={x} y={y} width={w} height={h} className="page-note-area" />)}
      {lines.map((line, i) => <polyline key={`line ${i}`} points={pairs(line)} strokeWidth={reach} className="page-note-line" />)}
    </g>
  );
}

/** Viewers have icons of their own for comments and files. This one stands for them. */
function NoteIcon({ box: { x, y, w, h }, isFile }: { box: Area; isFile: boolean }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${w / 20} ${h / 20})`} className="page-note-icon" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 2h12a2.5 2.5 0 0 1 2.5 2.5v8A2.5 2.5 0 0 1 16 15H9l-4 3.5V15H4a2.5 2.5 0 0 1-2.5-2.5v-8A2.5 2.5 0 0 1 4 2z" />
      {isFile ? <path d="m12.6 7.2-3.7 3.7a1 1 0 0 1-1.5-1.4l3.8-3.8a1.9 1.9 0 0 1 2.7 2.7l-3.6 3.5" /> : <path d="M5.5 6.5h9M5.5 10h6" />}
    </g>
  );
}

/** A frame for every line of a marking, and handles for what can get another size. */
export function NoteFrame({ note: { box, grip, shape: { areas }, kind }, px }: { note: NoteInfo; px: number }) {
  const pad = (kind === 'drawing' || kind === 'line' ? 3 : 1) * px;
  const frames = grip === 'none' && areas ? areas : [box];
  const around = ({ x, y, w, h }: Area) => ({ x: x - pad, y: y - pad, width: w + 2 * pad, height: h + 2 * pad });
  return (
    <>
      {frames.map((area, i) => <rect key={i} {...around(area)} className="page-frame" />)}
      {grip === 'none' ? null : <rect {...around(box)} fill="none" stroke="transparent" strokeWidth={9 * px} pointerEvents="stroke" data-grip="move" style={{ cursor: 'move', touchAction: 'none' }} />}
      {grip === 'resize' ? cornersOfArea(box).map(({ id, x, y }) => <Handle key={id} at={[x, y]} px={px} grip={id} cursor={cornerCursor([x, y], [box.x + box.w / 2, box.y + box.h / 2])} />) : null}
    </>
  );
}
