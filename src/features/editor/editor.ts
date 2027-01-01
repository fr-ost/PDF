/**
 * The editor without its looks: what is selected, what is being typed, and what
 * every command does to the document. It knows nothing about the screen; the
 * components show its state and pass on what someone does.
 */
import type { Area, EditorObject, ImageObject, TextObject } from '../../pdf/engines/annotations';
import { NOTICEABLE, overlap, shapeOf, type Shape } from '../../pdf/engines/layers';
import { consequences } from '../../pdf/forms/formula';
import type { DocumentForm, FieldValue, FieldWidget, FormField, SignaturePlace } from '../../pdf/forms/model';
import { applyMatrix, invertMatrix, type Matrix } from '../../pdf/matrix';
import { BOUND, type NoteInfo, type NoteKind } from '../../pdf/notes/model';
import { bundledFace, faceId } from '../../pdf/text/bundled';
import type { FontBook, PageFonts } from '../../pdf/text/metrics';
import type { Align, BlockChange, BlockInfo, ImageChange, ImageInfo, StyleInfo } from '../../pdf/text/model';
import { byId } from '../../utils/byId';
import { isEqual } from '../../utils/isEqual';
import { EMPTY_EDITS, withBlock, withField, withImage, withNote, withObject, withoutObject, type Edits, type PageEdits } from './edits';
import { findAll, type FindOptions } from './findText';
import { emptyHistory, record, redo, undo, type History } from './history';
import { areaAt, keepInside, placeOf, type DrawnWords } from './lettering';
import type { Look } from './looks';
import { DEFAULTS, areaAround, backInReach, kindOf, moveObject, newId, objectBounds, resizeArea, resizeObject, type Defaults, type Handle } from './objects';
import { cornersOf, fitPicture, moveMatrix, scaleMatrix } from './pictures';
import { originalText, showAdded, showBlock, showBox, type PageModel, type ShownText } from './shownText';
import type { Position } from './textLayout';
import { lengthOf, plainText, replaceText, restyle, sizeOf, styleForTyping, styleWith, stylesIn, typeInto, type StyledText } from './typing';

/** Something on a page: a text or a picture of the document, what other apps put above it, or an added object. */
export interface Item {
  page: number;
  kind: 'block' | 'image' | 'note' | 'object';
  id: string;
}

export type ToolId = 'edit' | 'text' | 'draw' | 'highlight' | 'underline' | 'strike' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'whiteout' | 'check' | 'cross' | 'dot' | 'link';

/** Tools for things that are usually needed more than once. */
const LASTING: ReadonlySet<ToolId> = new Set(['draw', 'highlight', 'underline', 'strike', 'whiteout', 'check', 'cross', 'dot']);

export interface Typing {
  /** Where the selection began. The caret is its other end. */
  anchor: number;
  caret: Position;
  /** Distance along the line that the caret keeps while it goes up and down. */
  goal?: number;
  /** A look that was chosen for what is typed next. */
  next?: { text: StyledText; style: number };
}

/** A form field on a page, by its place among the fields there. */
export interface FieldSpot {
  page: number;
  index: number;
  /** Its answer has just been undone or redone, so it has to come into sight. */
  isRevealed?: boolean;
}

const isSameSpot = (a: FieldSpot | undefined, b: FieldSpot): boolean => a?.page === b.page && a.index === b.index;

export interface EditorState {
  edits: Edits;
  canUndo: boolean;
  canRedo: boolean;
  tool: ToolId;
  selected?: Item;
  /** Set while someone types in the selected text. */
  typing?: Typing;
  /** An added text that is still, or again, without letters. */
  draft?: TextObject;
  /** The form field that is being filled in. */
  field?: FieldSpot;
  /** Where someone wants to sign next. It gets the keyboard. */
  place?: SignaturePlace;
  /** Where something has been undone or redone, so that it comes into sight. Another object every time. */
  reveal?: { page: number; area: Area };
  /** Whether something is being moved or resized. */
  isDragging: boolean;
  /** Words with letters that no font has: what was just typed, or what the selected picture shows. */
  lettering?: UnwrittenWords;
  /** Letters that could not be put in place of what was found. */
  missing: readonly string[];
  /** Where the notes of a page are after certain changes: links and markings go where their text goes. */
  notes: Readonly<Record<number, { after: PageEdits | undefined; notes: readonly NoteInfo[] }>>;
  defaults: Defaults;
}

export interface UnwrittenWords {
  text: string;
  /** The letters that no font has. */
  missing: readonly string[];
  /** What the text field contained when they were typed. */
  input?: { next: string; caret: number };
  /** How long their lines can be, in points. */
  room: number;
}

export interface EditorDocument {
  readonly pageCount: number;
  /** What is known about a page. Undefined while it is still being read. */
  page(index: number): PageModel | undefined;
  readonly book: FontBook;
  readonly form: Pick<DocumentForm, 'calculations' | 'signatures'>;
}

export interface Match {
  item: Item;
  from: number;
  to: number;
}

export type CaretMove = 'up' | 'down' | 'lineStart' | 'lineEnd' | 'start' | 'end';
/** The sides of a text's column, or the corner of a picture, see `cornersOf`. */
export type Grip = Handle | 'left' | 'right' | 0 | 1 | 2 | 3;
/** What can be changed about added objects. */
export type ObjectLook = Partial<{ stroke: string | null; fill: string | null; strokeWidth: number; color: string; width: number; url: string }>;

const FIRST_FONT = 'arimo-regular';
const FIRST_SIZE = 12;
/** Distance of drawn words from the edge of the page, in points. */
const MARGIN = 24;
/** Distance between an object and its copy, in points. */
const COPY_SHIFT = 12;
/** Notes of these kinds can have any proportions. The drawings of all others would be distorted. */
const ELASTIC: ReadonlySet<NoteKind> = new Set(['link', 'rectangle', 'ellipse', 'line', 'redaction']);

/** Removes the traces of calculations with fractions. */
const tidy = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

const rangeOf = ({ anchor, caret: { offset } }: Typing): [number, number] => [Math.min(anchor, offset), Math.max(anchor, offset)];
const itemOf = ({ page, id }: EditorObject): Item => ({ page, kind: 'object', id });

export class Editor {
  state: EditorState = { edits: EMPTY_EDITS, canUndo: false, canRedo: false, tool: 'edit', isDragging: false, missing: [], notes: {}, defaults: DEFAULTS };

  private history: History<Edits> = emptyHistory(EMPTY_EDITS);
  /** Counts what separates steps for undo, such as moving the caret. */
  private step = 0;
  private readonly listeners = new Set<() => void>();
  /** Added text is written with the fonts of the extension only. */
  private readonly ownFonts: PageFonts;
  private readonly shownBlocks = new Map<string, { change: BlockChange | undefined; shown: ShownText }>();
  private readonly shownObjects = new WeakMap<TextObject, ShownText>();
  private places?: { objects: Edits['objects']; open: SignaturePlace[] };

  constructor(
    readonly document: EditorDocument,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.ownFonts = document.book.page([]);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private update(patch: Partial<EditorState>): void {
    const next = { ...this.state, ...patch };
    if (isEqual(next, this.state)) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }

  /** Records a change. Changes with the same key belong to one step. */
  private commit(edits: Edits, key?: string, patch: Partial<EditorState> = {}, now = this.now()): void {
    this.history = record(this.history, edits, key, now);
    const { past, present, future } = this.history;
    this.update({ edits: present, canUndo: past.length > 0, canRedo: future.length > 0, ...patch });
  }

  // --- What is there ----------------------------------------------------------------

  private blockOf({ page, kind, id }: Item): BlockInfo | undefined {
    return kind === 'block' ? byId(this.document.page(page)?.text.blocks, id) : undefined;
  }

  private imageOf({ page, kind, id }: Item): ImageInfo | undefined {
    return kind === 'image' ? byId(this.document.page(page)?.text.images, id) : undefined;
  }

  /** The added object that an item stands for. */
  object({ kind, id }: Item): EditorObject | undefined {
    if (kind !== 'object') return undefined;
    const { edits, draft } = this.state;
    return byId(edits.objects, id) ?? (draft?.id === id ? draft : undefined);
  }

  /** What was changed of a text of the document. */
  private changeOf({ page, id }: Item): BlockChange | undefined {
    return this.state.edits.pages[page]?.blocks[id];
  }

  /** A picture of the document as it is now. Undefined if it is gone. */
  picture(item: Item): (ImageInfo & { change?: ImageChange }) | undefined {
    const info = this.imageOf(item);
    const change = this.state.edits.pages[item.page]?.images[item.id];
    if (!info || change?.deleted) return undefined;
    return { ...info, opacity: change?.opacity ?? info.opacity, change };
  }

  /** What the page showed of its notes after certain changes. */
  showNotes(page: number, after: PageEdits | undefined, notes: readonly NoteInfo[]): void {
    this.update({ notes: { ...this.state.notes, [page]: { after, notes } } });
  }

  /** A note, a marking or a link of the document as it is now. Undefined if it is gone. */
  note({ page, kind, id }: Item): NoteInfo | undefined {
    const original = kind === 'note' ? byId(this.document.page(page)?.text.notes, id) : undefined;
    const edits = this.state.edits.pages[page];
    const { area, url, deleted } = edits?.notes[id] ?? {};
    if (!original || deleted) return undefined;
    const last = this.state.notes[page];
    const shown = byId(last?.notes, id);
    // Some go together with their words.
    if (last && !shown && last.after === edits) return undefined;
    const isBack = !area && last?.after?.notes[id]?.area !== undefined;
    const now = shown && !isBack ? shown : original;
    return { ...now, ...(area && { box: area, shape: fitShape(now.shape, now.box, area) }), ...(original.grip === 'none' && { grip: 'none' }), ...(url !== undefined && { url }) };
  }

  /** The text box of another app that a text stands in, and where its edges are now. Undefined if it is gone. */
  boxOf(item: Item): { note: NoteInfo; area: Area } | undefined {
    const page = this.document.page(item.page);
    const block = this.blockOf(item);
    const original = block?.box && page?.text.notes.find((other) => other.block === item.id);
    const shown = original && this.shown(item);
    if (!page || !shown) return undefined;
    const last = this.state.notes[item.page];
    const isExact = last && last.after === this.state.edits.pages[item.page];
    const note = isExact ? byId(last.notes, original.id) : original;
    const area = note && (note.shape.areas?.[0] ?? note.box);
    const change = this.changeOf(item);
    return area && { note, area: isExact || !change ? area : showBox(page, area, block, shown, change) };
  }

  /** Links and markings around the caret, or on the selected text or picture. */
  notesHere(): Item[] {
    const { selected, typing } = this.state;
    // A text box lies above all of them.
    const isOnPage = selected && (selected.kind === 'image' || (selected.kind === 'block' && !this.boxOf(selected)));
    const area = isOnPage ? (typing ? this.caretArea(selected, typing) : this.bounds(selected)) : undefined;
    if (!selected || !area) return [];
    const isHere = ({ shape: { areas = [] } }: NoteInfo): boolean => areas.some(({ x, y, w, h }) => area.x <= x + w && area.x + area.w >= x && area.y < y + h && area.y + area.h > y);
    return this.items(selected.page).filter((item) => {
      const note = this.note(item);
      return note && BOUND.has(note.kind) && isHere(note);
    });
  }

  /** The middle of the caret. It can be at the edge of two lines. */
  private caretArea(item: Item, { caret }: Typing): Area | undefined {
    const shown = this.shown(item);
    if (!shown) return undefined;
    const { s, top, bottom } = shown.layout.caret(caret);
    const [x, y] = applyMatrix(shown.matrix, s, (top + bottom) / 2);
    return { x, y, w: 0, h: 0 };
  }

  private textOf(item: Item): StyledText | undefined {
    const object = this.object(item);
    if (object) return object.type === 'text' ? object : undefined;
    const block = this.blockOf(item);
    const change = this.changeOf(item);
    return block && !change?.deleted ? (change?.edit ?? originalText(block)) : undefined;
  }

  /** How a text looks and where it is. Undefined for everything else. */
  shown(item: Item): ShownText | undefined {
    const object = this.object(item);
    if (object) return object.type === 'text' ? this.shownObject(object) : undefined;
    const page = this.document.page(item.page);
    const block = this.blockOf(item);
    const change = this.changeOf(item);
    if (!page || !block || change?.deleted) return undefined;
    const key = `${item.page} ${item.id}`;
    const known = this.shownBlocks.get(key);
    if (known && known.change === change) return known.shown;
    const shown = showBlock(page, block, change);
    this.shownBlocks.set(key, { change, shown });
    return shown;
  }

  private shownObject(object: TextObject): ShownText {
    let shown = this.shownObjects.get(object);
    if (!shown) this.shownObjects.set(object, (shown = showAdded(object, this.ownFonts)));
    return shown;
  }

  private readonly sizeOfText = (object: TextObject): { width: number; height: number } => {
    const { column, layout } = this.shownObject(object);
    return { width: column.s1 - column.s0, height: layout.frame.top - layout.frame.bottom };
  };

  /** Everything on a page that can be selected: what the document has, then what was added. Text boxes are texts. */
  items(page: number): Item[] {
    const model = this.document.page(page);
    const all = (kind: Item['kind'], list: readonly { id: string }[] = []): Item[] => list.map(({ id }) => ({ page, kind, id }));
    const own = [...all('image', model?.text.images), ...all('block', model?.text.blocks), ...all('note', model?.text.notes.filter(({ block }) => block === undefined))];
    return [...own.filter((item) => this.exists(item)), ...this.state.edits.objects.filter((object) => object.page === page).map(itemOf)];
  }

  private exists(item: Item): boolean {
    return (this.object(item) ?? this.picture(item) ?? this.note(item) ?? this.textOf(item)) !== undefined;
  }

  /** Whether the letters of a text are known, so that it can be typed in. */
  isTypable(item: Item): boolean {
    return this.object(item)?.type === 'text' || !!this.blockOf(item)?.editable;
  }

  /** The area of an item on the displayed page. */
  bounds(item: Item): Area | undefined {
    const object = this.object(item);
    if (object) return objectBounds(object, this.sizeOfText);
    const above = this.note(item)?.box ?? this.boxOf(item)?.area;
    if (above) return above;
    const shown = this.shown(item);
    const picture = this.picture(item);
    const toView = this.document.page(item.page)?.toView;
    let corners: [number, number][] = [];
    if (shown) {
      const { s0, s1, top, bottom } = shown.layout.frame;
      corners = [[s0, bottom], [s1, bottom], [s1, top], [s0, top]].map(([s, t]) => applyMatrix(shown.matrix, s!, t!));
    } else if (picture && toView) corners = cornersOf(picture, toView, picture.change?.matrix);
    return corners.length ? areaAround(corners.map(([x]) => x), corners.map(([, y]) => y)) : undefined;
  }

  // --- Selecting --------------------------------------------------------------------

  /** Goes to an item, or to none. */
  private go(selected: Item | undefined, typing?: Typing, patch: Partial<EditorState> = {}): void {
    this.step++;
    const { draft } = this.state;
    this.update({ selected, typing, draft: draft && draft.id === selected?.id && typing ? draft : undefined, field: undefined, place: undefined, lettering: undefined, missing: [], ...patch });
  }

  setTool(tool: ToolId): void {
    this.go(undefined, undefined, { tool });
  }

  select(item: Item | undefined): void {
    this.go(item);
  }

  /** Goes to the next (1) or previous (-1) item of a page, from top to bottom. Returns false behind the last one. */
  selectNext(page: number, direction: 1 | -1): boolean {
    const { selected, typing } = this.state;
    const placed = this.items(page).map((item) => ({ item, area: this.bounds(item)! }));
    const items = placed.sort((a, b) => a.area.y - b.area.y || a.area.x - b.area.x).map(({ item }) => item);
    const at = selected?.page === page ? items.findIndex((item) => isEqual(item, selected)) : -1;
    const next = items[at < 0 ? (direction > 0 ? 0 : items.length - 1) : at + direction];
    if (next && typing) this.startTyping(next, { offset: this.shown(next)?.layout.length ?? 0 });
    else this.select(next);
    return next !== undefined;
  }

  /** Leaves the text, then the selection, then the tool. */
  escape(): void {
    const { selected, typing, draft } = this.state;
    if (typing && selected && draft?.id !== selected.id) this.go(selected);
    else if (selected) this.go(undefined);
    else this.setTool('edit');
  }

  /** Puts the caret into a text, or selects the text if its letters are unknown. */
  startTyping(item: Item, caret: Position, anchor = caret.offset): void {
    this.go(item, this.isTypable(item) ? { anchor, caret } : undefined);
  }

  setCaret(anchor: number, caret: Position, goal?: number): void {
    const { selected, typing } = this.state;
    if (!typing || (isEqual(typing.caret, caret) && typing.anchor === anchor && typing.goal === goal)) return;
    this.go(selected, { anchor, caret, ...(goal !== undefined && { goal }) });
  }

  moveCaret(move: CaretMove, isExtending: boolean): void {
    const { selected, typing } = this.state;
    const layout = selected && this.shown(selected)?.layout;
    if (!typing || !layout) return;
    const { caret } = typing;
    let goal: number | undefined;
    let next: Position;
    if (move === 'up' || move === 'down') {
      goal = typing.goal ?? layout.caret(caret).s;
      next = layout.vertical(caret, move === 'up' ? -1 : 1, goal);
    } else if (move === 'lineStart' || move === 'lineEnd') next = layout.lineEdge(caret, move === 'lineStart' ? 'start' : 'end');
    else next = { offset: move === 'start' ? 0 : layout.length };
    this.setCaret(isExtending ? typing.anchor : next.offset, next, goal);
  }

  // --- Typing -----------------------------------------------------------------------

  /**
   * Takes over what the text field contains: its text, and where the caret is.
   * If no font has some of the new letters, nothing changes until it is clear
   * whether the words become a picture or are written without these letters.
   */
  type(next: string, caret: number, isPartial = false): void {
    const { selected, typing, lettering } = this.state;
    const current = selected && this.textOf(selected);
    if (!typing || !current || (lettering && !isPartial)) return;
    const result = typeInto(typing.next?.text ?? current, next, caret, typing.next?.style);
    const old = new Set(current.chars);
    const missing = new Set<string>();
    let position = 0;
    let dropped = 0;
    const chars = result.text.chars.filter((char) => {
      const start = position;
      position += sizeOf(char);
      if (old.has(char) || this.canWrite(selected, result.text.styles[char.style]!, char.text)) return true;
      missing.add(char.text);
      if (start < result.caret) dropped += sizeOf(char);
      return false;
    });
    if (missing.size && !isPartial) {
      const typed = plainText(result.text.chars.filter((char) => !old.has(char)));
      this.update({ lettering: { text: typed, missing: [...missing], input: { next, caret }, room: this.roomForWords() } });
      return;
    }
    const offset = result.caret - dropped;
    const text = isEqual(chars, current.chars) ? current : { ...result.text, chars };
    this.commitText(selected, text, `typing-${this.step}`, { typing: { anchor: offset, caret: { offset }, ...(text === current && { next: typing.next }) }, lettering: undefined });
  }

  private canWrite(item: Item, { font }: StyleInfo, text: string): boolean {
    if (!text.trim() || sizeOf({ text, style: 0 }) === 0) return true;
    const fonts = item.kind === 'object' ? this.ownFonts : this.document.page(item.page)!.fonts;
    return fonts.writer(font, text) !== undefined;
  }

  private withText(item: Item, { chars, styles }: StyledText): Edits {
    const { edits } = this.state;
    const object = this.object(item) as TextObject | undefined;
    if (object) return chars.length ? withObject(edits, { ...object, chars, styles }) : withoutObject(edits, item.id);
    const { align, left, right } = this.changeOf(item)?.edit ?? {};
    return withBlock(edits, item.page, this.blockOf(item)!, { edit: { chars, styles, align, left, right }, deleted: undefined });
  }

  private commitText(item: Item, text: StyledText, key: string, patch: Partial<EditorState> = {}): void {
    const object = this.object(item) as TextObject | undefined;
    this.commit(this.withText(item, text), key, { ...(object && { draft: text.chars.length ? undefined : { ...object, ...text } }), ...patch });
  }

  // --- Words as pictures ------------------------------------------------------------

  /** Where a line begins that is typed at the caret, on the displayed page. */
  private lineStart(): [number, number] {
    const { selected, typing } = this.state;
    const { layout, placement, matrix } = this.shown(selected!)!;
    const { s, line } = layout.caret({ offset: rangeOf(typing!)[0] });
    return applyMatrix(matrix, s, placement.lines[line]!.t);
  }

  private roomForWords(): number {
    const { selected } = this.state;
    const object = this.object(selected!);
    const { width } = this.document.page(selected!.page)!;
    const [x] = this.lineStart();
    const end = object?.type === 'text' && object.width !== undefined ? object.x + object.width : width - MARGIN;
    return Math.max(width / 4, end - x);
  }

  /** Opens the words of a picture, to change them. Returns false if it shows none. */
  openLettering(item: Item): boolean {
    const object = this.object(item);
    if (object?.type !== 'image' || !object.lettering) return false;
    const { text, room } = object.lettering;
    this.go(item, undefined, { lettering: { text, missing: [], room: room * placeOf(object, object.lettering).size } });
    return true;
  }

  closeLettering(): void {
    this.update({ lettering: undefined });
  }

  /** Puts words where they were typed, or in place of those in the selected picture. */
  addLettering(words: DrawnWords): void {
    const { selected, edits, lettering } = this.state;
    const page = selected && this.document.page(selected.page);
    if (!page || !lettering) return;
    const { assetId } = words;
    const object = this.object(selected);
    this.step++;
    if (object?.type === 'image') {
      const area = keepInside(areaAt(placeOf(object, object.lettering!).start, words), page);
      this.commit(withObject(edits, { ...object, ...area, assetId, lettering: words.lettering }), undefined, { lettering: undefined });
      return;
    }
    const current = this.textOf(selected)!;
    const area = keepInside(areaAt(this.lineStart(), words), page);
    const picture: ImageObject = { id: newId(), page: selected.page, type: 'image', assetId, lettering: words.lettering, opacity: this.opacity(), ...area };
    // What was selected makes room for them.
    const old = new Set(current.chars);
    const chars = typeInto(current, lettering.input!.next, lettering.input!.caret).text.chars.filter((char) => old.has(char));
    const rest = chars.length === current.chars.length ? edits : this.withText(selected, { ...current, chars });
    this.commit(withObject(rest, picture), undefined, { selected: itemOf(picture), typing: undefined, draft: undefined, lettering: undefined, tool: 'edit' });
  }

  /** Begins a new text where someone clicked, or in the box that they drew. */
  placeText(page: number, x: number, y: number, width?: number): void {
    const model = this.document.page(page);
    if (!model) return;
    const draft: TextObject = { id: newId(), page, type: 'text', x, y, opacity: 1, align: 'left', chars: [], styles: [this.styleOfNewText(model)], ...(width !== undefined && { width }) };
    // A click is where the middle of the line should be.
    if (width === undefined) draft.y -= this.sizeOfText(draft).height / 2;
    this.go(undefined, undefined, { tool: 'edit' });
    this.update({ selected: itemOf(draft), typing: { anchor: 0, caret: { offset: 0 } }, draft });
  }

  /** Adds a finished text, such as a date. */
  addText(page: number, x: number, y: number, text: string): void {
    this.placeText(page, x, y);
    this.type(text, text.length);
  }

  /** New text looks like most of the text on the page, unless something else was chosen. */
  private styleOfNewText({ text: { blocks }, fonts }: PageModel): StyleInfo {
    const used = new Map<string, { style: StyleInfo; count: number }>();
    for (const { chars, styles } of blocks) {
      for (const char of chars) {
        const style = styles[char.style]!;
        const key = `${style.font} ${style.size} ${style.color}`;
        const entry = used.get(key);
        if (entry) entry.count++;
        else used.set(key, { style, count: 1 });
      }
    }
    const usual = [...used.values()].reduce<{ style: StyleInfo; count: number } | undefined>((best, next) => (best && best.count >= next.count ? best : next), undefined)?.style;
    const substitute = usual && fonts.book.get(usual.font)?.substitute;
    const font = substitute && bundledFace(substitute) ? faceId(substitute.replace(/-[a-z]+$/, ''), false, false) : FIRST_FONT;
    return {
      font, size: usual ? Math.round(usual.size * 10) / 10 : FIRST_SIZE, color: usual?.color ?? '#000000', opacity: 1, rise: 0, spacing: 0, stretch: 1, slant: 0,
      ...this.state.defaults.text,
    };
  }

  // --- Looks ------------------------------------------------------------------------

  /** The letters that a look is for: the selected ones, or the whole text. While `isTyping`, the caret is enough. */
  private reach(text: StyledText, isTyping: boolean): [from: number, to: number] {
    const { typing } = this.state;
    const range = typing && rangeOf(typing);
    return range && (isTyping || range[0] !== range[1]) ? range : [0, lengthOf(text.chars)];
  }

  /** The looks of the selected letters. If there are none, those of the whole text, or while `isTyping` of what is typed next. */
  looks(isTyping = false): StyleInfo[] {
    const { selected, typing } = this.state;
    const text = selected && this.textOf(selected);
    if (!text) return [];
    if (typing?.next) return [typing.next.text.styles[typing.next.style]!];
    return stylesIn(text, ...this.reach(text, isTyping)).map((style) => text.styles[style]!);
  }

  /** The letters that a look is for, to find a font that has them. */
  sample(): string {
    const { selected, typing } = this.state;
    const text = selected && this.textOf(selected);
    if (!text) return '';
    const all = plainText(text.chars);
    const [from, to] = typing ? rangeOf(typing) : [0, 0];
    return from === to ? all : all.slice(from, to);
  }

  /** The fonts that the selected text can use. */
  fonts(): PageFonts {
    const { selected } = this.state;
    return (selected?.kind === 'block' && this.document.page(selected.page)?.fonts) || this.ownFonts;
  }

  /**
   * Changes the looks that `looks` returns. Whoever clicks on a text and chooses
   * a size wants to see the text change, and whoever presses Ctrl+B in the
   * middle of a sentence wants to go on in bold.
   */
  format(look: (style: StyleInfo) => Look, isTyping = false): void {
    const { selected, typing } = this.state;
    const text = selected && this.textOf(selected);
    if (!text) return;
    const [from, to] = this.reach(text, isTyping || typing?.next !== undefined);
    const key = `format-${this.step}`;
    if (text.chars.length === 0) {
      const [first, ...others] = text.styles as [StyleInfo, ...StyleInfo[]];
      this.commitText(selected, { chars: [], styles: [{ ...first, ...look(first) }, ...others] }, key);
    } else if (typing && from === to) {
      const next = typing.next ?? { text, style: styleForTyping(text, from) };
      this.update({ typing: { ...typing, next: styleWith(next.text, next.style, look) } });
    } else this.commitText(selected, restyle(text, from, to, look), key);
    if (selected.kind === 'object') this.rememberText();
  }

  /** The next new text looks like this one. */
  private rememberText(): void {
    const [look] = this.looks();
    if (look) this.update({ defaults: { ...this.state.defaults, text: { font: look.font, size: look.size, color: look.color } } });
  }

  setAlign(align: Align): void {
    const { selected, edits } = this.state;
    const text = selected && this.textOf(selected);
    if (!text) return;
    const object = this.object(selected) as TextObject | undefined;
    if (object) {
      if (object.chars.length) this.commit(withObject(edits, { ...object, align }));
      else this.update({ draft: { ...object, align } });
      return;
    }
    const { left, right } = this.changeOf(selected)?.edit ?? {};
    this.commit(withBlock(edits, selected.page, this.blockOf(selected)!, { edit: { chars: text.chars, styles: text.styles, align, left, right } }));
  }

  /** Changes the selected object. The next one of its kind looks the same. Links of the document can get another address. */
  change(look: ObjectLook): void {
    const { selected, edits, defaults } = this.state;
    const object = selected && this.object(selected);
    if (selected && this.note(selected)?.kind === 'link' && look.url !== undefined) {
      const original = byId(this.document.page(selected.page)?.text.notes, selected.id);
      // Without an address of its own, a link leads where it led before.
      this.commit(withNote(edits, selected.page, selected.id, { url: look.url === (original?.url ?? '') ? undefined : look.url }), `change-url-${this.step}`);
    }
    if (!object) return;
    const own = Object.fromEntries(Object.entries(look).filter(([key]) => key in object));
    const kind = kindOf(object);
    this.commit(withObject(edits, { ...object, ...own } as EditorObject), `change-${Object.keys(own).join()}-${this.step}`, kind && { defaults: { ...defaults, [kind]: { ...defaults[kind], ...own } } });
  }

  setDefaults<K extends keyof Defaults>(kind: K, look: Partial<Defaults[K]>): void {
    const { defaults } = this.state;
    this.update({ defaults: { ...defaults, [kind]: { ...defaults[kind], ...look } } });
  }

  /** Opacity of what is selected. */
  opacity(): number {
    const { selected } = this.state;
    if (!selected) return 1;
    return this.object(selected)?.opacity ?? this.picture(selected)?.opacity ?? this.looks()[0]?.opacity ?? 1;
  }

  setOpacity(opacity: number): void {
    const { selected, edits, defaults } = this.state;
    if (!selected) return;
    const key = `opacity-${this.step}`;
    const object = this.object(selected);
    const image = this.imageOf(selected);
    if (object) {
      const kind = kindOf(object);
      this.commit(withObject(edits, { ...object, opacity }), key, kind && { defaults: { ...defaults, [kind]: { ...defaults[kind], opacity } } });
    } else if (image) this.commit(withImage(edits, selected.page, selected.id, { opacity: opacity === image.opacity ? undefined : opacity }), key);
    else {
      const text = this.textOf(selected);
      if (text) this.commitText(selected, restyle(text, 0, lengthOf(text.chars), () => ({ opacity })), key);
    }
  }

  // --- Moving and resizing ----------------------------------------------------------

  /** Moves an item by a distance on the displayed page, counted from where it is now. */
  private mover(item: Item): (dx: number, dy: number) => Edits {
    const { edits } = this.state;
    const page = this.document.page(item.page);
    const bounds = this.bounds(item);
    if (!page || !bounds) return () => edits;
    const { toView, width, height } = page;
    const object = this.object(item);
    const block = this.blockOf(item);
    const change = this.changeOf(item);
    const image = this.picture(item);
    const note = this.note(item);
    const back = invertMatrix(toView) ?? [1, 0, 0, 1, 0, 0];
    return (x, y) => {
      const [correctionX, correctionY] = backInReach({ ...bounds, x: bounds.x + x, y: bounds.y + y }, width, height);
      const [dx, dy] = [x + correctionX, y + correctionY];
      if (object) return withObject(edits, moveObject(object, dx, dy));
      if (note) return note.grip === 'none' ? edits : this.placeNote(edits, item, { ...bounds, x: bounds.x + dx, y: bounds.y + dy });
      if (image) return this.placePicture(edits, item, image, moveMatrix(image.change?.matrix ?? image.matrix, toView, dx, dy));
      const [ax, ay] = [back[0] * dx + back[2] * dy, back[1] * dx + back[3] * dy];
      return withBlock(edits, item.page, block!, { dx: tidy((change?.dx ?? 0) + ax), dy: tidy((change?.dy ?? 0) + ay) });
    };
  }

  private placePicture(edits: Edits, { page, id }: Item, { matrix: original }: ImageInfo, next: Matrix): Edits {
    const matrix = next.map(tidy) as Matrix;
    return withImage(edits, page, id, { matrix: matrix.every((v, i) => Math.abs(v - original[i]!) < 1e-5) ? undefined : matrix });
  }

  private placeNote(edits: Edits, { page, id }: Item, { x, y, w, h }: Area): Edits {
    return withNote(edits, page, id, { area: { x: tidy(x), y: tidy(y), w: tidy(w), h: tidy(h) } });
  }

  /** Runs a gesture: everything until `drop` is one step. */
  private gesture<T extends unknown[]>(item: Item, change: (...to: T) => Edits): (...to: T) => void {
    if (!isEqual(this.state.selected, item)) this.select(item);
    const key = `gesture-${++this.step}`;
    return (...to) => this.commit(change(...to), key, { isDragging: true }, 0);
  }

  drag(item: Item): (dx: number, dy: number) => void {
    return this.gesture(item, this.mover(item));
  }

  resize(item: Item, grip: Grip): (x: number, y: number) => void {
    return this.gesture(item, this.resizer(item, grip));
  }

  drop(): void {
    this.step++;
    this.update({ isDragging: false });
  }

  nudge(dx: number, dy: number): void {
    const { selected } = this.state;
    if (selected) this.commit(this.mover(selected)(dx, dy), `nudge-${this.step}`);
  }

  private resizer(item: Item, grip: Grip): (x: number, y: number) => Edits {
    const { edits } = this.state;
    const object = this.object(item);
    if (grip === 'left' || grip === 'right') return this.columnResizer(item, grip);
    if (typeof grip === 'number') {
      const image = this.picture(item);
      const toView = this.document.page(item.page)?.toView;
      if (!image || !toView) return () => edits;
      const matrix = image.change?.matrix ?? image.matrix;
      const corners = cornersOf(image, toView, matrix);
      return (x, y) => this.placePicture(edits, item, image, scaleMatrix(matrix, toView, corners[(grip + 2) % 4]!, corners[grip]!, [x, y]));
    }
    const note = this.note(item);
    if (note) return (x, y) => (note.grip === 'resize' ? this.placeNote(edits, item, resizeArea(note.box, grip, x, y, !ELASTIC.has(note.kind))) : edits);
    return (x, y) => (object ? withObject(edits, resizeObject(object, grip, x, y)) : edits);
  }

  /** Makes the column of a text wider or narrower. */
  private columnResizer(item: Item, side: 'left' | 'right'): (x: number, y: number) => Edits {
    const { edits } = this.state;
    const shown = this.shown(item);
    const back = shown && invertMatrix(shown.matrix);
    if (!back) return () => edits;
    const { text, align, column: { s0, s1 } } = shown;
    const least = 2 * Math.max(...text.styles.map(({ size }) => size));
    return (x, y) => {
      const [s] = applyMatrix(back, x, y);
      const [left, right] = side === 'left' ? [Math.min(s, s1 - least), s1] : [s0, Math.max(s, s0 + least)];
      const object = this.object(item);
      if (object?.type === 'text') return withObject(edits, { ...object, x: tidy(shown.matrix[4] + left), width: tidy(right - left) });
      return withBlock(edits, item.page, this.blockOf(item)!, { edit: { chars: text.chars, styles: text.styles, align, left: tidy(left), right: tidy(right) } });
    };
  }

  // --- Objects ----------------------------------------------------------------------

  add(object: EditorObject): void {
    this.step++;
    const isLasting = LASTING.has(this.state.tool);
    this.commit(withObject(this.state.edits, object), undefined, { typing: undefined, draft: undefined, place: undefined, ...(isLasting ? { selected: undefined } : { selected: itemOf(object), tool: 'edit' }) });
  }

  /** Puts the new state of an object where the old one was. */
  replace(object: EditorObject): void {
    this.step++;
    this.commit(withObject(this.state.edits, object));
  }

  duplicate(): void {
    const { selected } = this.state;
    const object = selected && this.object(selected);
    if (!object) return;
    const copy = { ...moveObject(object, COPY_SHIFT, COPY_SHIFT), id: newId() };
    this.commit(withObject(this.state.edits, copy));
    this.select(itemOf(copy));
  }

  toFront(): void {
    const { selected, edits } = this.state;
    const object = selected && this.object(selected);
    if (object) this.commit(withObject(withoutObject(edits, object.id), object));
  }

  remove(): void {
    const { selected, edits } = this.state;
    if (!selected) return;
    const { page, id } = selected;
    const block = this.blockOf(selected);
    let next = withoutObject(edits, id);
    if (block) next = withBlock(edits, page, block, { edit: undefined, dx: undefined, dy: undefined, deleted: true });
    else if (this.imageOf(selected)) next = withImage(edits, page, id, { matrix: undefined, replacement: undefined, opacity: undefined, deleted: true });
    else if (this.note(selected)) next = withNote(edits, page, id, { area: undefined, url: undefined, deleted: true });
    this.commit(next, undefined, { selected: undefined, typing: undefined, draft: undefined });
  }

  /** Puts another picture where the selected picture of the document is. */
  replacePicture(picture: string, size: { width: number; height: number }): void {
    const { selected, edits } = this.state;
    const image = selected && this.imageOf(selected);
    const toView = selected && this.document.page(selected.page)?.toView;
    if (image && toView) this.commit(withImage(edits, selected.page, selected.id, { replacement: { picture, fit: fitPicture(image, size, toView).map(tidy) as Matrix } }));
  }

  // --- Forms ------------------------------------------------------------------------

  /** What stands in a form field now. */
  answer({ name, pages, value }: FormField): FieldValue {
    const answers = this.state.edits.pages[pages[0] ?? -1]?.fields ?? {};
    return Object.hasOwn(answers, name) ? answers[name]! : value;
  }

  enterField(spot: FieldSpot): void {
    if (!isSameSpot(this.state.field, spot)) this.go(undefined, undefined, { field: spot });
  }

  leaveField(spot: FieldSpot): void {
    if (isSameSpot(this.state.field, spot)) this.go(undefined);
  }

  /** Finds a field whose answer has changed, preferably where someone already is. */
  private spotOf(changes: readonly { page: number; name: string }[]): FieldSpot | undefined {
    const fieldsOf = (page: number): readonly FieldWidget[] => this.document.page(page)?.text.fields ?? [];
    const { field: current } = this.state;
    if (current && changes.some(({ name }) => fieldsOf(current.page)[current.index]?.field.name === name)) return { ...current, isRevealed: true };
    // Totals only follow what someone has done.
    for (const { page, name } of changes) {
      const index = fieldsOf(page).findIndex(({ field }) => field.name === name && !field.isCalculated);
      if (index >= 0) return { page, index, isRevealed: true };
    }
    return undefined;
  }

  /** Answers a field. Totals that depend on it follow in the same step. */
  fill(field: FormField, value: FieldValue): void {
    const isTyped = field.kind === 'text' || !!field.isEditable;
    let edits = withField(this.state.edits, field, value);
    const answerTo = (input: FormField): FieldValue => (input.name === field.name ? value : this.answer(input));
    for (const next of consequences(this.document.form.calculations, field.name, answerTo)) edits = withField(edits, next.field, next.value);
    this.commit(edits, isTyped ? `field-${field.name}-${this.step}` : undefined, { selected: undefined, typing: undefined, draft: undefined });
  }

  // --- Signing ----------------------------------------------------------------------

  /** The places of the form that nobody has signed yet: the saved file has nothing on top of them. */
  openPlaces(): SignaturePlace[] {
    const { objects } = this.state.edits;
    if (this.places?.objects !== objects) {
      const shapes = objects.filter(({ type }) => type !== 'link').map((object) => ({ page: object.page, shape: shapeOf(object, this.sizeOfText) }));
      const isOpen = ({ page, area }: SignaturePlace): boolean => !shapes.some((own) => own.page === page && overlap(own.shape, area) >= NOTICEABLE);
      this.places = { objects, open: this.document.form.signatures.filter(isOpen) };
    }
    return this.places.open;
  }

  /** The place that an added object lies on. */
  placeOf(item: Item): SignaturePlace | undefined {
    const object = this.object(item);
    return object && this.document.form.signatures.find(({ page, area }) => page === object.page && overlap(shapeOf(object, this.sizeOfText), area) >= NOTICEABLE);
  }

  /** The next open place behind the one where someone is, or from a page on. */
  nextPlace(page = 0): SignaturePlace | undefined {
    const { signatures } = this.document.form;
    const { place, selected } = this.state;
    const at = place ?? (selected && this.placeOf(selected));
    const from = at ? signatures.indexOf(at) + 1 : Math.max(0, signatures.findIndex((other) => other.page >= page));
    const open = this.openPlaces();
    return [...signatures.slice(from), ...signatures.slice(0, from)].find((other) => open.includes(other));
  }

  showPlace(place: SignaturePlace): void {
    this.go(undefined, undefined, { tool: 'edit', place });
  }

  leavePlace(place: SignaturePlace): void {
    if (this.state.place === place) this.update({ place: undefined });
  }

  // --- Undo -------------------------------------------------------------------------

  undo(): void {
    this.travel(undo(this.history));
  }

  redo(): void {
    this.travel(redo(this.history));
  }

  /** Goes to another state of the document, and to the place where it differs. */
  private travel(history: History<Edits>): void {
    const { edits: before, selected, typing } = this.state;
    if (history.present === before) return;
    const oldTexts = new Map<Item, StyledText | undefined>();
    const changed = changedItems(before, history.present);
    for (const item of changed) oldTexts.set(item, this.textOf(item));
    this.history = history;
    const { past, present, future } = history;
    this.step++;
    this.state = { ...this.state, edits: present, canUndo: past.length > 0, canRedo: future.length > 0, draft: undefined, missing: [] };
    let next = changed.length === 1 ? changed[0] : selected;
    if (next && !this.exists(next)) next = undefined;
    const text = next && this.textOf(next);
    const old = next && oldTexts.get(next);
    const caret = typing && text && old && this.isTypable(next!) ? { offset: endOfChange(old, text) } : undefined;
    const field = changed.length ? undefined : this.spotOf(changedAnswers(before, present));
    const area = changed.length === 1 && next && !caret ? this.bounds(next) : undefined;
    this.state = { ...this.state, selected: next, typing: caret && { anchor: caret.offset, caret }, field, place: undefined, ...(area && { reveal: { page: next!.page, area } }) };
    for (const listener of [...this.listeners]) listener();
  }

  // --- Find and replace -------------------------------------------------------------

  /** Finds text in all pages that have been read, in the document's text and in added text. */
  find(query: string, options: FindOptions): Match[] {
    const matches: Match[] = [];
    for (let page = 0; page < this.document.pageCount; page++) {
      for (const item of this.items(page)) {
        const text = this.textOf(item);
        if (text) for (const [from, to] of findAll(plainText(text.chars), query, options)) matches.push({ item, from, to });
      }
    }
    return matches;
  }

  showMatch({ item, from, to }: Match): void {
    this.startTyping(item, { offset: to }, from);
  }

  /** Replaces what was found, in one step. Returns how often; nothing changes if a font lacks a letter. */
  replaceMatches(matches: readonly Match[], replacement: string): number {
    const texts = new Map<string, { item: Item; text: StyledText }>();
    const missing = new Set<string>();
    let count = 0;
    // From the back, so that the places of the others stay the same.
    for (const { item, from, to } of matches.toSorted((a, b) => b.from - a.from)) {
      const key = `${item.page} ${item.kind} ${item.id}`;
      const text = texts.get(key)?.text ?? this.textOf(item);
      if (!text || !this.isTypable(item)) continue;
      const next = replaceText(text, from, to, replacement);
      const known = new Set(text.chars);
      for (const char of next.chars) if (!known.has(char) && !this.canWrite(item, next.styles[char.style]!, char.text)) missing.add(char.text);
      texts.set(key, { item, text: next });
      count++;
    }
    if (missing.size) {
      this.update({ missing: [...missing] });
      return 0;
    }
    const { edits } = this.state;
    let result = edits;
    for (const { item, text } of texts.values()) {
      const object = this.object(item);
      const { align, left, right } = this.changeOf(item)?.edit ?? {};
      if (object) result = text.chars.length ? withObject(result, { ...object, ...text } as TextObject) : withoutObject(result, item.id);
      else result = withBlock(result, item.page, this.blockOf(item)!, { edit: { ...text, align, left, right } });
    }
    this.commit(result, undefined, { selected: undefined, typing: undefined, draft: undefined, missing: [] });
    return count;
  }
}

/** Moves and stretches a shape along with the box around it. */
function fitShape({ areas, lines }: Shape, from: Area, to: Area): Shape {
  const [sx, sy] = [from.w ? to.w / from.w : 1, from.h ? to.h / from.h : 1];
  const [x, y] = [(v: number) => to.x + (v - from.x) * sx, (v: number) => to.y + (v - from.y) * sy];
  return {
    ...(areas && { areas: areas.map((area) => ({ x: x(area.x), y: y(area.y), w: area.w * sx, h: area.h * sy })) }),
    ...(lines && { lines: lines.map((points) => points.map((v, i) => (i % 2 ? y(v) : x(v)))) }),
  };
}

/** The items that differ between two states of the document. */
function changedItems(before: Edits, after: Edits): Item[] {
  const items: Item[] = [];
  const old = new Map(before.objects.map((object) => [object.id, object]));
  const now = new Map(after.objects.map((object) => [object.id, object]));
  for (const object of new Map([...old, ...now]).values()) if (old.get(object.id) !== now.get(object.id)) items.push(itemOf(object));
  for (const page of new Set([...Object.keys(before.pages), ...Object.keys(after.pages)].map(Number))) {
    for (const [kind, part] of [['block', 'blocks'], ['image', 'images'], ['note', 'notes']] as const) {
      const [a, b] = [before.pages[page]?.[part] ?? {}, after.pages[page]?.[part] ?? {}];
      for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[id] !== b[id]) items.push({ page, kind, id });
    }
  }
  return items;
}

/** The fields whose answers differ between two states, on every page that shows them. */
function changedAnswers(before: Edits, after: Edits): { page: number; name: string }[] {
  return [...new Set([...Object.keys(before.pages), ...Object.keys(after.pages)].map(Number))].sort((a, b) => a - b).flatMap((page) => {
    const [a, b] = [before.pages[page]?.fields ?? {}, after.pages[page]?.fields ?? {}];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => a[name] !== b[name]).map((name) => ({ page, name }));
  });
}

/** Where the part ends that was changed. */
function endOfChange(old: StyledText, text: StyledText): number {
  let tail = 0;
  const [a, b] = [old.chars, text.chars];
  while (tail < Math.min(a.length, b.length) && isEqual(a[a.length - 1 - tail], b[b.length - 1 - tail])) tail++;
  return lengthOf(b.slice(0, b.length - tail));
}
