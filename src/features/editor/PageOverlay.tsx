/**
 * What can be pointed at on a page: its texts and pictures, the notes of other
 * apps, what was added to it, and the frame, the handles and the caret of what
 * is selected. Turns clicks and drags into commands for the editor.
 */
import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { pointsToSvgPath, type Area, type EditorObject } from '../../pdf/engines/annotations';
import type { Box } from '../../pdf/engines/geometry';
import { applyMatrix, invertMatrix, transformBox } from '../../pdf/matrix';
import { BOUND, type NoteInfo } from '../../pdf/notes/model';
import { cn } from '../../utils/cn';
import { isEqual } from '../../utils/isEqual';
import type { SignaturePlace } from '../../pdf/forms/model';
import type { PageEdits } from './edits';
import { FieldLayer } from './FieldLayer';
import type { ShownAnswers } from './fields';
import type { Editor, EditorState, Grip, Item, Match, ToolId } from './editor';
import { Handle, cornerCursor } from './Handle';
import { markFrom } from './markup';
import { NoteFrame, NoteView } from './NoteView';
import { areaAround, cornersOfArea, handlesOf, newId } from './objects';
import { ObjectView, svgMatrix } from './ObjectView';
import { colorAround } from './pageColor';
import { cornersOf } from './pictures';
import type { Session } from './session';
import type { ShownText } from './shownText';
import { SignaturePlaces } from './SignaturePlaces';
import { TextField } from './TextField';
import { paragraphAt, wordAt, type Position } from './textLayout';
import { plainText } from './typing';

type Point = [x: number, y: number];

/** Distance between a text and its frame, in pixels of the screen. */
const PADDING = 5;
/** Pixels that the pointer has to move before something is dragged. */
const THRESHOLD = 3;
/** Pictures that cover this much of the page are its background. */
const BACKDROP = 0.85;
/** Notes that cover this much of the page, such as a stamp across it, must not be in the way of what is below them. */
const WIDE = 0.2;
/** Sizes of what a click creates, in points. */
const SHAPE_SIZE: Point = [120, 70];
const LINE_LENGTH = 100;
const MARK_SIZE = 14;

const itemKey = ({ kind, id }: Item): string => `${kind}:${id}`;
/** A drawing that covers the page and is measured in its points. */
const canvasOf = (width: number, height: number) => ({ viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', className: 'absolute inset-0 h-full w-full overflow-visible' });
const polygon = (points: readonly (readonly [number, number])[]): string => points.map((point) => point.join()).join(' ');

/** The rectangle of a text's lines, in its own coordinates. */
function TextArea({ shown, pad, children, ...rest }: { shown: ShownText; pad: number; children?: ReactNode; className?: string; style?: { cursor?: string } }) {
  const { s0, s1, top, bottom } = shown.layout.frame;
  return (
    <g transform={svgMatrix(shown.matrix)}>
      <rect x={s0 - pad} y={bottom - pad} width={Math.max(0, s1 - s0) + 2 * pad} height={top - bottom + 2 * pad} {...rest} />
      {children}
    </g>
  );
}

/** The document's own texts and pictures, and what other apps put above them. `edits`, `notes` and `version` say when they have changed. */
const PageItems = memo(function PageItems({ editor, index, pad, reach, selected }: { editor: Editor; index: number; pad: number; reach: number; edits: PageEdits | undefined; notes: unknown; version: number; /** Key of what is selected. */ selected: string | undefined }) {
  const page = editor.document.page(index);
  if (!page) return null;
  const items = editor.items(index).filter(({ kind }) => kind !== 'object');
  const size = (item: Item): number => {
    const area = editor.bounds(item);
    return area ? area.w * area.h : 0;
  };
  const pictures = items.filter((item) => item.kind === 'image' && size(item) < BACKDROP * page.width * page.height);
  // Small texts can stand in front of large ones.
  const texts = items.filter(({ kind }) => kind === 'block').map((item) => ({ item, box: editor.boxOf(item), size: size(item) })).sort((a, b) => b.size - a.size);
  const notes = items.flatMap((item) => (item.kind === 'note' ? { key: itemKey(item), note: editor.note(item)! } : []));
  const isWide = ({ w, h }: Area): boolean => w * h > WIDE * page.width * page.height;
  const isBelow = ({ note }: { note: NoteInfo }): boolean => note.kind === 'link' || isWide(note.box);
  const isMarking = (entry: { note: NoteInfo }): boolean => !isBelow(entry) && BOUND.has(entry.note.kind);
  const show = (entries: typeof notes): ReactNode => entries.map(({ key, note }) => <NoteView key={key} itemKey={key} note={note} reach={reach} isSelected={key === selected} />);
  const write = ({ item, box }: (typeof texts)[number]): ReactNode => {
    const shown = editor.shown(item);
    const key = itemKey(item);
    const look = { className: 'page-text', ...(!editor.isTypable(item) && { style: { cursor: 'move' } }) };
    return shown ? (
      <g key={key} data-item={key} data-testid="page-text" className={key === selected ? 'is-selected' : undefined}>
        {/* All of a text box is there to click, also beside its letters. */}
        {box && !isWide(box.area) ? <rect x={box.area.x} y={box.area.y} width={box.area.w} height={box.area.h} {...look} /> : <TextArea shown={shown} pad={pad} {...look} />}
      </g>
    ) : null;
  };
  /** What has a place of its own above the page, from bottom to top. */
  const order = new Map(page.text.notes.map(({ id }, i) => [id, i]));
  const placed = [
    ...notes.filter((entry) => !isBelow(entry) && !isMarking(entry)).map((entry) => ({ id: entry.note.id, view: show([entry]) })),
    ...texts.flatMap((entry) => (entry.box ? { id: entry.box.note.id, view: write(entry) } : [])),
  ].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  // A click on words that are marked or linked is for the words.
  return (
    <>
      {show(notes.filter(isBelow))}
      {pictures.map((item) => {
        const picture = editor.picture(item)!;
        const key = itemKey(item);
        return (
          <g key={key} data-item={key} data-testid="page-picture" className={key === selected ? 'is-selected' : undefined}>
            <polygon points={polygon(cornersOf(picture, page.toView, picture.change?.matrix))} className="page-picture" />
          </g>
        );
      })}
      {show(notes.filter(isMarking))}
      {texts.filter(({ box }) => !box).map(write)}
      {placed.map(({ id, view }) => <g key={id}>{view}</g>)}
    </>
  );
});

/** Where an added object can be taken hold of. */
function ObjectArea({ object, shown, pad, reach, isSelected }: { object: EditorObject; shown: ShownText | undefined; pad: number; reach: number; isSelected: boolean }) {
  switch (object.type) {
    case 'text':
      return shown ? <TextArea shown={shown} pad={pad} className="page-text" /> : null;
    case 'draw':
      return <path d={pointsToSvgPath(object.points)} fill="none" stroke="transparent" strokeWidth={Math.max(object.width, reach)} strokeLinecap="round" strokeLinejoin="round" pointerEvents="stroke" />;
    case 'line':
    case 'arrow':
      return <line x1={object.x1} y1={object.y1} x2={object.x2} y2={object.y2} stroke="transparent" strokeWidth={Math.max(object.width, reach)} strokeLinecap="round" pointerEvents="stroke" />;
    case 'highlight':
      // Selected, it lets clicks through to the text below it.
      return <>{object.areas.map(({ x, y, w, h }, i) => <rect key={i} x={x} y={y} width={w} height={h} fill="transparent" pointerEvents={isSelected ? 'none' : 'all'} />)}</>;
    case 'ellipse':
      return <ellipse cx={object.x + object.w / 2} cy={object.y + object.h / 2} rx={object.w / 2} ry={object.h / 2} fill="transparent" stroke="transparent" strokeWidth={Math.max(object.strokeWidth, reach)} pointerEvents={object.fill ? 'all' : 'stroke'} />;
    default: {
      const isHollow = object.type === 'rect' && !object.fill;
      return <rect x={object.x} y={object.y} width={object.w} height={object.h} fill="transparent" stroke="transparent" strokeWidth={object.type === 'rect' ? Math.max(object.strokeWidth, reach) : 0} pointerEvents={isHollow ? 'stroke' : 'all'} />;
    }
  }
}

/** The frame of a selected text in its own coordinates: around its column, or around the text box that it stands in. */
function frameOf({ layout: { frame: { top, bottom } }, column: { s0, s1 }, matrix }: ShownText, box: Area | undefined, px: number): Box {
  const back = invertMatrix(matrix);
  // The edges of a box are crooked for a text that runs slanted through it.
  const isInBox = box && back && Math.abs(matrix[0] * matrix[1]) < 1e-6;
  const [x0, y0, x1, y1] = isInBox ? transformBox([box.x, box.y, box.x + box.w, box.y + box.h], back) : [s0, bottom, s1, top];
  const pad = (isInBox ? 1 : PADDING) * px;
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

/** Frame and handles of what is selected, all of it a constant size on the screen. */
function Selection({ editor, item, px }: { editor: Editor; item: Item; px: number }) {
  const shown = editor.shown(item);
  if (shown) {
    const { matrix } = shown;
    const [left, low, right, high] = frameOf(shown, editor.boxOf(item)?.area, px);
    const [width, height] = [right - left, high - low];
    const isSteep = Math.abs(matrix[1]) > Math.abs(matrix[0]);
    const middle = (low + high) / 2;
    const size = 20 * px;
    return (
      <g transform={svgMatrix(matrix)}>
        <rect x={left} y={low} width={width} height={height} className="page-frame" />
        <rect x={left} y={low} width={width} height={height} fill="none" stroke="transparent" strokeWidth={9 * px} pointerEvents="stroke" data-grip="move" style={{ cursor: 'move', touchAction: 'none' }} />
        <g data-grip="move" data-testid="move-grip" transform={`translate(${left} ${high + 4 * px}) scale(${px})`} style={{ cursor: 'move', touchAction: 'none' }}>
          <rect width={size / px} height={size / px} rx={5} fill="var(--page-accent)" />
          <path d="M10 4.5v11M4.5 10h11M8.2 6.2 10 4.4l1.8 1.8M8.2 13.8l1.8 1.8 1.8-1.8M6.2 8.2 4.4 10l1.8 1.8M13.8 8.2l1.8 1.8-1.8 1.8" fill="none" stroke="#fff" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
        </g>
        {editor.isTypable(item) ? (['left', 'right'] as const).map((side) => <Handle key={side} at={[side === 'left' ? left : right, middle]} px={px} grip={side} cursor={isSteep ? 'ns-resize' : 'ew-resize'} />) : null}
      </g>
    );
  }
  const picture = editor.picture(item);
  const toView = editor.document.page(item.page)?.toView;
  if (picture && toView) {
    const corners = cornersOf(picture, toView, picture.change?.matrix);
    const middle: Point = [(corners[0]![0] + corners[2]![0]) / 2, (corners[0]![1] + corners[2]![1]) / 2];
    return (
      <>
        <polygon points={polygon(corners)} className="page-frame" />
        {corners.map((corner, i) => <Handle key={i} at={corner} px={px} grip={i as 0 | 1 | 2 | 3} cursor={cornerCursor(corner, middle)} />)}
      </>
    );
  }
  const note = editor.note(item);
  if (note) return <NoteFrame note={note} px={px} />;
  const object = editor.object(item);
  const area = object && editor.bounds(item);
  if (!area) return null;
  const pad = object.type === 'highlight' || object.type === 'draw' ? 3 * px : 0;
  const isLine = object.type === 'line' || object.type === 'arrow';
  return (
    <>
      {isLine ? null : <rect x={area.x - pad} y={area.y - pad} width={area.w + 2 * pad} height={area.h + 2 * pad} className="page-frame" />}
      {isLine ? null : <rect x={area.x - pad} y={area.y - pad} width={area.w + 2 * pad} height={area.h + 2 * pad} fill="none" stroke="transparent" strokeWidth={9 * px} pointerEvents="stroke" data-grip="move" style={{ cursor: 'move', touchAction: 'none' }} />}
      {handlesOf(object).map(({ id, x, y }) => <Handle key={id} at={[x, y]} px={px} grip={id} cursor={isLine ? 'move' : cornerCursor([x, y], [area.x + area.w / 2, area.y + area.h / 2])} />)}
    </>
  );
}

/** The selected letters and the caret. */
function Caret({ shown, typing, px }: { shown: ShownText; typing: NonNullable<EditorState['typing']>; px: number }) {
  const { anchor, caret } = typing;
  const [from, to] = [Math.min(anchor, caret.offset), Math.max(anchor, caret.offset)];
  const { s, top, bottom } = shown.layout.caret(caret);
  return (
    <g transform={svgMatrix(shown.matrix)} pointerEvents="none">
      {shown.layout.boxes(from, to).map((box, i) => <rect key={i} x={box.s0} y={box.bottom} width={Math.max(0, box.s1 - box.s0)} height={box.top - box.bottom} className="page-selection" />)}
      {/* A new element starts to blink from the beginning, so the caret is visible while it moves. */}
      <rect key={`${caret.offset} ${s} ${top}`} data-testid="caret" x={s - 0.75 * px} y={bottom} width={1.5 * px} height={top - bottom} className="page-caret" />
    </g>
  );
}

interface Gesture {
  pointer: number;
  /** Nothing happens before the finger is lifted. */
  isTap?: boolean;
  move: (to: Point, event: PointerEvent) => void;
  end?: () => void;
}

/** Form fields look after the pointer and the keyboard themselves. */
const isInForm = ({ target }: { target: EventTarget }): boolean => (target as Element).closest('[data-form]') !== null;

const isMarkup = (tool: ToolId): tool is 'highlight' | 'underline' | 'strike' => tool === 'highlight' || tool === 'underline' || tool === 'strike';

export function PageOverlay({ session, index, state, version, zoom, matches, current, canvas, picture, onSign }: {
  session: Session;
  index: number;
  state: EditorState;
  version: number;
  /** Pixels of the screen per point. */
  zoom: number;
  matches: readonly Match[];
  current: Match | undefined;
  canvas: RefObject<HTMLCanvasElement | null>;
  /** What the canvas shows of the form. Undefined while it is empty. */
  picture: ShownAnswers | undefined;
  onSign: (place: SignaturePlace) => void;
}) {
  const { document, editor } = session;
  const { width, height } = document.sizes[index]!;
  const { tool, selected, typing, draft, edits, defaults } = state;
  const px = 1 / zoom;
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const clicks = useRef({ time: -Infinity, x: 0, y: 0, count: 0 });
  /** What is being drawn. It belongs to the document when the pointer is released. */
  const [creating, setCreating] = useState<EditorObject | Area>();
  const objects = useMemo(() => edits.objects.filter((object) => object.page === index), [edits.objects, index]);
  const open = editor.openPlaces();
  const places = useMemo(() => open.filter(({ page }) => page === index), [open, index]);
  const own = selected?.page === index ? selected : undefined;
  const isEditing = tool === 'edit';

  const pointOf = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => {
    const box = root.current!.getBoundingClientRect();
    return [((clientX - box.left) / box.width) * width, ((clientY - box.top) / box.height) * height];
  };
  const positionIn = (item: Item, [x, y]: Point): Position => {
    const shown = editor.shown(item)!;
    const [s, t] = applyMatrix(invertMatrix(shown.matrix) ?? [1, 0, 0, 1, 0, 0], x, y);
    return shown.layout.hit(s, t);
  };
  const countClicks = ({ timeStamp, clientX, clientY }: PointerEvent): number => {
    const last = clicks.current;
    const isAgain = timeStamp - last.time < 450 && Math.hypot(clientX - last.x, clientY - last.y) < 5;
    clicks.current = { time: timeStamp, x: clientX, y: clientY, count: isAgain ? last.count + 1 : 1 };
    return clicks.current.count;
  };

  // --- What a press begins ------------------------------------------------------------

  const beginText = (item: Item, at: Point, event: PointerEvent): Omit<Gesture, 'pointer'> => {
    const isSame = isEqual(state.selected, item) && state.typing;
    const count = countClicks(event);
    const position = positionIn(item, at);
    if (event.shiftKey && isSame) {
      const { anchor } = isSame;
      editor.setCaret(anchor, position);
      return { move: (to) => editor.setCaret(anchor, positionIn(item, to)) };
    }
    const unit = count % 3 === 2 ? wordAt : count % 3 === 0 ? paragraphAt : undefined;
    const rangeAt = ({ offset }: Position): [number, number] => (unit ? unit(plainText(editor.shown(item)!.text.chars), offset) : [offset, offset]);
    const [from, to] = rangeAt(position);
    editor.startTyping(item, unit ? { offset: to } : position, from);
    return {
      move: (point) => {
        const next = positionIn(item, point);
        const [start, end] = rangeAt(next);
        if (!unit) editor.setCaret(from, next);
        else if (start < from) editor.setCaret(to, { offset: start });
        else editor.setCaret(from, { offset: Math.max(to, end) });
      },
    };
  };

  const itemAt = (element: Element | null | undefined): Item | undefined => {
    const [kind, id] = element?.closest<SVGElement>('[data-item]')?.dataset.item?.split(/:(.*)/) ?? [];
    return kind && id ? { page: index, kind: kind as Item['kind'], id } : undefined;
  };
  /** Another click on a note is for what lies below it. */
  const goBelow = (item: Item, at: Point, { clientX, clientY }: { clientX: number; clientY: number }): void => {
    const all = root.current!.ownerDocument.elementsFromPoint(clientX, clientY).filter((element) => root.current!.contains(element)).map(itemAt);
    const below = all.find((other) => other && !isEqual(other, item));
    if (!below) return;
    if (editor.shown(below) && editor.isTypable(below)) editor.startTyping(below, positionIn(below, at));
    else editor.select(below);
  };

  const beginMove = (item: Item, at: Point, event: PointerEvent): Omit<Gesture, 'pointer'> => {
    const isNew = !isEqual(state.selected, item);
    const isAgain = countClicks(event) === 1 && !isNew;
    if (isNew) editor.select(item);
    const press = { clientX: event.clientX, clientY: event.clientY };
    let drag: ((dx: number, dy: number) => void) | undefined;
    return {
      move: ([x, y], { shiftKey }) => {
        const [dx, dy] = [x - at[0], y - at[1]];
        if (!drag && Math.hypot(dx, dy) < THRESHOLD * px) return;
        drag ??= editor.drag(item);
        const isFlat = Math.abs(dx) >= Math.abs(dy);
        drag(shiftKey && !isFlat ? 0 : dx, shiftKey && isFlat ? 0 : dy);
      },
      end: () => {
        if (drag) editor.drop();
        else if (isAgain && item.kind === 'note') goBelow(item, at, press);
        else if (!isNew) editor.openLettering(item);
      },
    };
  };

  const beginResize = (item: Item, grip: Grip, at: Point): Omit<Gesture, 'pointer'> => {
    const object = editor.object(item);
    const line = object && (object.type === 'line' || object.type === 'arrow') ? object : undefined;
    const note = editor.note(item);
    const handle = (note ? cornersOfArea(note.box) : object ? handlesOf(object) : []).find(({ id }) => id === grip);
    const picture = typeof grip === 'number' && editor.picture(item);
    const corner = picture && cornersOf(picture, document.page(index)!.toView, picture.change?.matrix)[grip as 0];
    const text = grip === 'left' || grip === 'right' ? editor.shown(item) : undefined;
    const from: Point = handle ? [handle.x, handle.y] : corner || (text ? edgeAt(text, grip as 'left', at) : at);
    let resize: ((x: number, y: number) => void) | undefined;
    return {
      move: ([x, y], { shiftKey }) => {
        const to: Point = [from[0] + x - at[0], from[1] + y - at[1]];
        resize ??= editor.resize(item, grip);
        resize(...(line && shiftKey ? alongAxis(grip === 'p1' ? [line.x2, line.y2] : [line.x1, line.y1], to) : to));
      },
      end: () => resize && editor.drop(),
    };
  };

  const beginObject = (at: Point): Omit<Gesture, 'pointer'> => {
    const base = { id: newId(), page: index };
    let object: EditorObject | Area | undefined;
    const show = (next: EditorObject | Area | undefined): void => setCreating((object = next));
    const finish = (): void => {
      setCreating(undefined);
      if (object && 'type' in object) editor.add(object);
    };
    const box = (to: Point, isSquare = false): Area => {
      const [dx, dy] = [to[0] - at[0], to[1] - at[1]];
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      return areaAround([at[0], at[0] + (isSquare ? side * Math.sign(dx || 1) : dx)], [at[1], at[1] + (isSquare ? side * Math.sign(dy || 1) : dy)]);
    };
    const isTiny = (area: Area): boolean => area.w < THRESHOLD * px && area.h < THRESHOLD * px;

    if (tool === 'draw') {
      const { opacity, ...look } = defaults.draw;
      const points = [...at];
      show({ ...base, type: 'draw', points: [...points], opacity, ...look });
      return {
        move: ([x, y], event) => {
          // A pen reports more points than there are frames.
          const all = event.nativeEvent.getCoalescedEvents?.() ?? [];
          for (const point of all.length > 1 ? all.map(pointOf) : [[x, y] as Point]) {
            if (Math.hypot(point[0] - points.at(-2)!, point[1] - points.at(-1)!) >= 1.2 * px) points.push(...point);
          }
          show({ ...base, type: 'draw', points: [...points], opacity, ...look });
        },
        end: () => {
          // A single point is drawn as a dot.
          if (points.length < 4) object = { ...base, type: 'draw', points: [...points, points[0]! + 0.5, points[1]!], opacity, ...look };
          finish();
        },
      };
    }
    if (isMarkup(tool)) {
      const { color, opacity } = defaults[tool];
      const make = (areas: Area[]): EditorObject => ({ ...base, type: 'highlight', areas, color, opacity, ...(tool !== 'highlight' && { line: tool }) });
      // Along the lines of a text, or any area where there is none, such as in a scan.
      const text = markFrom(editor.items(index).flatMap((item) => editor.shown(item) ?? []), at);
      let areas: Area[] = [];
      return {
        move: (to) => {
          areas = text ? text.to(to) : [box(to)].filter((area) => !isTiny(area));
          show(areas.length ? make(areas) : undefined);
        },
        end: () => {
          if (!areas.length) areas = text?.word() ?? [];
          object = areas.length ? make(areas) : undefined;
          finish();
        },
      };
    }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'whiteout' || tool === 'link') {
      const make = (area: Area): EditorObject => {
        if (tool === 'whiteout') return { ...base, type: 'whiteout', color: '#ffffff', opacity: 1, ...area };
        return tool === 'link' ? { ...base, type: 'link', url: '', opacity: 1, ...area } : { ...base, type: tool, ...defaults.shape, ...area };
      };
      return {
        move: (to, { shiftKey }) => show(make(box(to, shiftKey && tool !== 'link' && tool !== 'whiteout'))),
        end: () => {
          const area = object as Area | undefined;
          const isClick = !area || isTiny(area);
          if (tool === 'whiteout' || tool === 'link') object = isClick ? undefined : object;
          else if (isClick) object = make({ x: at[0] - SHAPE_SIZE[0] / 2, y: at[1] - SHAPE_SIZE[1] / 2, w: SHAPE_SIZE[0], h: SHAPE_SIZE[1] });
          if (object && tool === 'whiteout' && canvas.current) object = { ...make(area!), color: colorAround(canvas.current, canvas.current.width / width, area!) } as EditorObject;
          finish();
        },
      };
    }
    if (tool === 'line' || tool === 'arrow') {
      const make = ([x2, y2]: Point): EditorObject => ({ ...base, type: tool, x1: at[0], y1: at[1], x2, y2, ...defaults.line });
      return {
        move: (to, { shiftKey }) => show(make(shiftKey ? alongAxis(at, to) : to)),
        end: () => {
          const line = object as { x2: number; y2: number } | undefined;
          if (!line || Math.hypot(line.x2 - at[0], line.y2 - at[1]) < THRESHOLD * px) object = make([at[0] + LINE_LENGTH, at[1]]);
          finish();
        },
      };
    }
    if (tool === 'check' || tool === 'cross' || tool === 'dot') {
      const make = ([x, y]: Point): EditorObject => ({ ...base, type: 'mark', mark: tool, x: x - MARK_SIZE / 2, y: y - MARK_SIZE / 2, w: MARK_SIZE, h: MARK_SIZE, ...defaults.mark });
      show(make(at));
      return { move: (to) => show(make(to)), end: finish };
    }
    // New text: a click puts the caret there, a drag draws its column.
    return {
      move: (to) => show(box(to)),
      end: () => {
        setCreating(undefined);
        const area = object as Area | undefined;
        if (area && area.w > 20 * px) editor.placeText(index, area.x, area.y, area.w);
        else editor.placeText(index, ...at);
      },
    };
  };

  const begin = (event: PointerEvent, at: Point): Omit<Gesture, 'pointer'> | undefined => {
    const target = event.target as Element;
    const grip = target.closest<SVGElement>('[data-grip]')?.dataset.grip;
    if (grip && own) return grip === 'move' ? beginMove(own, at, event) : beginResize(own, /^\d$/.test(grip) ? (Number(grip) as 0) : (grip as Grip), at);
    if (!isEditing) return beginObject(at);
    const item = itemAt(target);
    if (!item) {
      editor.select(undefined);
      return undefined;
    }
    return editor.shown(item) && editor.isTypable(item) ? beginText(item, at, event) : beginMove(item, at, event);
  };

  /** Takes the keyboard from a text or a field. */
  const leave = useCallback((): void => root.current!.focus({ preventScroll: true }), []);
  const start = (event: PointerEvent, at: Point): Omit<Gesture, 'pointer'> | undefined => {
    const next = begin(event, at);
    // The keyboard goes where the pointer went.
    if (editor.state.typing && field.current) field.current.focus({ preventScroll: true });
    else leave();
    return next;
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !event.isPrimary || gesture.current || isInForm(event)) return;
    const at = pointOf(event);
    // A finger may be about to scroll. Only what is selected already can be dragged with it.
    const isTap = event.pointerType === 'touch' && isEditing && !(event.target as Element).closest('[data-grip], .is-selected');
    const next = isTap ? { move: () => undefined, end: () => start(event, at)?.end?.() } : start(event, at);
    if (!next) return;
    if (!isTap) root.current!.setPointerCapture(event.pointerId);
    gesture.current = { pointer: event.pointerId, isTap, ...next };
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (gesture.current?.pointer === event.pointerId) gesture.current.move(pointOf(event), event);
  };
  const onPointerEnd = (event: PointerEvent): void => {
    if (gesture.current?.pointer !== event.pointerId) return;
    const { end, isTap } = gesture.current;
    gesture.current = null;
    // The browser cancels a tap that turns into scrolling.
    if (!isTap || event.type === 'pointerup') end?.();
  };

  /** Goes through what is on the page, and into a text. Everything else is the same wherever the keyboard is. */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (typing || event.ctrlKey || event.metaKey || event.altKey || isInForm(event)) return;
    if (event.key === 'Enter') {
      const address = root.current!.ownerDocument.querySelector<HTMLInputElement>('[data-link-address]');
      if (!own) editor.selectNext(index, 1);
      else if (editor.shown(own)) editor.startTyping(own, { offset: editor.shown(own)!.layout.length });
      else if (address) address.focus();
      else if (!editor.openLettering(own)) return;
    } else if (event.key !== 'Tab' || !own || !editor.selectNext(index, event.shiftKey ? -1 : 1)) return;
    event.preventDefault();
  };

  const shown = own && editor.shown(own);
  /** What was found is selected, too, but has its own colour. */
  const isFound = typing && current && isEqual(own, current.item) && typing.anchor === current.from && typing.caret.offset === current.to;
  return (
    <>
      {matches.length > 0 ? (
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full mix-blend-multiply" aria-hidden>
          {matches.map((match, i) => {
            const text = editor.shown(match.item);
            return text ? (
              <g key={i} transform={svgMatrix(text.matrix)} data-testid="found" className={match === current ? 'page-match is-current' : 'page-match'}>
                {text.layout.boxes(match.from, match.to).map((box, k) => <rect key={k} x={box.s0} y={box.bottom} width={Math.max(0, box.s1 - box.s0)} height={box.top - box.bottom} />)}
              </g>
            ) : null;
          })}
        </svg>
      ) : null}
      <div
        ref={root}
        tabIndex={0}
        role="group"
        aria-label={`Page ${index + 1}. Press Enter to go through what is on it.`}
        data-testid="editor-overlay"
        data-page={index}
        className={cn('page-overlay absolute inset-0 select-none', isEditing ? 'is-editing' : tool === 'text' ? 'cursor-text touch-none' : 'cursor-crosshair touch-none')}
        onKeyDown={onKeyDown}
        onMouseDown={(event) => !isInForm(event) && event.preventDefault()}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <svg {...canvasOf(width, height)}>
          <PageItems editor={editor} index={index} pad={2 * px} reach={12 * px} edits={edits.pages[index]} notes={state.notes[index]} version={version} selected={own && itemKey(own)} />
        </svg>
        {picture ? <FieldLayer session={session} index={index} edits={edits.pages[index]} version={version} active={state.field?.page === index ? state.field : undefined} zoom={zoom} picture={picture} isUsable={isEditing} onLeave={leave} /> : null}
        <SignaturePlaces editor={editor} places={places} wanted={state.place} zoom={zoom} isUsable={isEditing} onSign={onSign} />
        {/* What was added lies on top of the fields. Beside it, they get the pointer. */}
        <svg {...canvasOf(width, height)} pointerEvents="none">
          <g pointerEvents="visiblePainted">
            {objects.map((object) => {
              const item: Item = { page: index, kind: 'object', id: object.id };
              return (
                <g key={object.id} data-item={itemKey(item)} data-testid={`object-${object.type}`} className={cn(object.type !== 'text' && 'cursor-move', own?.id === object.id && 'is-selected')}>
                  <ObjectArea object={object} shown={object.type === 'text' ? editor.shown(item) : undefined} pad={2 * px} reach={12 * px} isSelected={own?.id === object.id} />
                </g>
              );
            })}
          </g>
          {creating && 'type' in creating && creating.type !== 'text' ? <ObjectView object={creating} /> : null}
          {creating && !('type' in creating) ? <rect x={creating.x} y={creating.y} width={creating.w} height={creating.h} className="page-frame" /> : null}
          {shown && typing && !isFound ? <Caret shown={shown} typing={typing} px={px} /> : null}
          <g pointerEvents="visiblePainted">{own && (own.kind !== 'object' || draft || editor.object(own)) ? <Selection editor={editor} item={own} px={px} /> : null}</g>
        </svg>
      </div>
      {shown && typing ? <TextField ref={field} editor={editor} item={own} shown={shown} typing={typing} zoom={zoom} isPointing={() => gesture.current !== null} onLeave={leave} /> : null}
    </>
  );
}

/** The point on the edge of a text's column that is next to another one. */
function edgeAt({ matrix, column: { s0, s1 } }: ShownText, side: 'left' | 'right', [x, y]: Point): Point {
  const [, t] = applyMatrix(invertMatrix(matrix) ?? [1, 0, 0, 1, 0, 0], x, y);
  return applyMatrix(matrix, side === 'left' ? s0 : s1, t);
}

/** The point at the same distance whose direction is a multiple of 45°. */
function alongAxis([x0, y0]: Point, [x, y]: Point): Point {
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(y - y0, x - x0) / step) * step;
  const length = Math.hypot(x - x0, y - y0);
  return [x0 + length * Math.cos(angle), y0 + length * Math.sin(angle)];
}
