/**
 * Keeps the picture of a page up to date while the page is edited.
 *
 * The exact picture is the page of the changed file, drawn by PDF.js, and that
 * takes a moment. So the text or picture that is being changed is drawn here, on
 * top of the page without it. When nothing has changed for an instant, the exact
 * picture takes over; both look the same.
 */
import { BOUND, type NoteInfo } from '../../pdf/notes/model';
import type { PageChanges } from '../../pdf/text/model';
import { PdfToolError } from '../../pdf/errors';
import { applyMatrix, invertMatrix, multiplyMatrix, type Matrix } from '../../pdf/matrix';
import { NUDGE, releaseCanvas, renderPageToCanvas } from '../../pdf/renderers/render';
import { isEqual } from '../../utils/isEqual';
import { drawText, isDrawable } from './drawText';
import { changesOf, isBlank, isSameBelow, type PageEdits, type Part } from './edits';
import type { LiveFonts } from './liveFonts';
import type { ExactPage, OpenDocument } from './openDocument';
import { runsOf, type ShownText } from './shownText';

type Point = readonly [x: number, y: number];
/** In pixels: left, top, right, bottom. */
type Rect = [number, number, number, number];

/** A text or a picture of the document that is being changed. */
export interface Live {
  part: Part;
  shown?: ShownText;
  /** Where the corners of a picture are now, see `cornersOf`. */
  corners?: readonly Point[];
}

export interface View {
  edits: PageEdits | undefined;
  /** Pixels per point. */
  scale: number;
  live?: Live;
}

/** What the canvas shows: the page of the file, or that with a change that was drawn over it. */
export type Painted = 'exact' | 'live';

export interface PainterOptions {
  /** Also gets the changes that the canvas shows now. */
  onPaint?: (painted: Painted, edits: PageEdits | undefined) => void;
  /** Where the notes of the page are after certain changes. */
  onNotes?: (edits: PageEdits | undefined, notes: readonly NoteInfo[]) => void;
  onError?: (error: unknown) => void;
  makeCanvas?: () => HTMLCanvasElement;
  /** How long nothing may change before the exact picture is made, in milliseconds. */
  pause?: number;
}

/** A page with certain changes. It stays open to be drawn in other sizes. */
class ChangedPage {
  private current: { changes: PageChanges; page: Promise<ExactPage> } | undefined;

  constructor(
    private readonly document: OpenDocument,
    private readonly index: number,
  ) {}

  get(changes: PageChanges): Promise<ExactPage> {
    if (this.current && isEqual(this.current.changes, changes)) return this.current.page;
    this.close();
    const page = this.document.exact(this.index, changes);
    const current = (this.current = { changes, page });
    page.catch(() => {
      if (this.current === current) this.current = undefined;
    });
    return page;
  }

  close(): void {
    this.current?.page.then(({ close }) => close(), () => undefined);
    this.current = undefined;
  }
}

/** The page without the part that is being changed. */
interface Base {
  changes: Required<PageChanges>;
  part: Part;
  scale: number;
  canvas?: HTMLCanvasElement;
  abort: AbortController;
}

/** How a picture of the document looked when it was last drawn. */
interface Snapshot {
  image: string;
  of: object;
  canvas: HTMLCanvasElement;
  x: number;
  y: number;
  corners: Point[];
}

/** What an exact picture shows. */
interface Target extends Pick<View, 'edits' | 'scale'> {
  /** A text without letters that someone may go on typing in. A text box is still there as long as they do. */
  blank: Part | undefined;
}

const targetOf = ({ edits, scale, live }: View): Target => {
  const block = live?.part.block;
  return { edits, scale, blank: block !== undefined && isBlank(edits?.blocks[block]) ? { block } : undefined };
};
const isSameTarget = (a: Target | undefined, b: Target): boolean => !!a && a.edits === b.edits && a.scale === b.scale && a.blank?.block === b.blank?.block;

const isCancelled = (error: unknown): boolean => error instanceof PdfToolError && error.code === 'CANCELLED';
const context2d = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => canvas.getContext('2d', { alpha: false })!;

export class PagePainter {
  private view: View | undefined;
  /** The exact picture on the canvas. Undefined while something was drawn over it. */
  private exact: Target | undefined;
  /** What could not be shown is not tried again. */
  private failed: Target | undefined;
  private base: Base | undefined;
  private snapshot: Snapshot | undefined;
  /** Where something was drawn over the page. Undefined if all of the canvas has to be painted again. */
  private liveArea: Rect | undefined;
  private isPainting = false;
  private isClosed = false;
  private abort = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly askedFonts = new Set<string>();
  private readonly exactPage: ChangedPage;
  private readonly basePage: ChangedPage;
  private readonly makeCanvas: () => HTMLCanvasElement;
  private readonly pause: number;

  constructor(
    doc: OpenDocument,
    index: number,
    private readonly fonts: LiveFonts,
    private readonly canvas: HTMLCanvasElement,
    private readonly options: PainterOptions = {},
  ) {
    this.exactPage = new ChangedPage(doc, index);
    this.basePage = new ChangedPage(doc, index);
    this.makeCanvas = options.makeCanvas ?? (() => document.createElement('canvas'));
    this.pause = options.pause ?? 150;
  }

  update(view: View): void {
    if (this.isClosed) return;
    // What is being drawn would have the wrong size.
    if (this.view && this.view.scale !== view.scale) this.abort.abort();
    this.view = view;
    this.refresh();
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.timer);
    this.abort.abort();
    this.dropBase();
    this.dropSnapshot();
    this.exactPage.close();
    this.basePage.close();
    releaseCanvas(this.canvas);
  }

  private refresh(): void {
    const { view } = this;
    if (!view || this.isClosed) return;
    clearTimeout(this.timer);
    const { scale, live } = view;
    const target = targetOf(view);
    const base = live && this.canDraw(live) ? this.baseFor(view, live.part) : undefined;
    if (!base) this.dropBase();
    if (isSameTarget(this.exact, target)) {
      if (live?.corners) this.takeSnapshot(live, scale);
      return;
    }
    if (base?.canvas) this.paintLive(base.canvas, live!, scale);
    if (isSameTarget(this.failed, target)) return;
    if (base) this.timer = setTimeout(() => void this.paintExact(), this.pause);
    else void this.paintExact();
  }

  // --- The exact picture ------------------------------------------------------------

  /** Makes the exact picture, one at a time. Goes on until it shows the newest state. */
  private async paintExact(): Promise<void> {
    if (this.isPainting) return;
    this.isPainting = true;
    const view = this.view!;
    const target = targetOf(view);
    this.abort = new AbortController();
    const { signal } = this.abort;
    /** Something older is still better than nothing, unless the newest state is already there. */
    const isWanted = (): boolean => !this.isClosed && this.view!.scale === target.scale && (this.view!.edits === target.edits || !this.base?.canvas);
    try {
      const { page, notes } = await this.exactPage.get(changesOf(target.edits, target.blank));
      if (!this.isClosed) this.options.onNotes?.(target.edits, notes);
      if (isWanted()) {
        const { canvas } = await renderPageToCanvas(page, target.scale / page.userUnit, { canvas: this.makeCanvas(), signal });
        if (isWanted()) this.showExact(canvas, target);
        releaseCanvas(canvas);
        if (notes.some(({ kind, block }) => (kind !== 'link' && BOUND.has(kind)) || (block !== undefined && block === view.live?.part.block))) this.renewBase(view);
      }
    } catch (error) {
      if (!this.isClosed && !isCancelled(error)) {
        this.failed = target;
        this.options.onError?.(error);
      }
    } finally {
      this.isPainting = false;
    }
    if (this.view !== view) this.refresh();
  }

  private showExact(picture: HTMLCanvasElement, target: Target): void {
    const { edits, scale } = target;
    this.fit(picture);
    context2d(this.canvas).drawImage(picture, 0, 0);
    this.exact = target;
    this.liveArea = undefined;
    const { live } = this.view!;
    if (live?.corners && this.view!.edits === edits) this.takeSnapshot(live, scale);
    this.options.onPaint?.('exact', edits);
  }

  /** Gives the canvas the size of another one. Returns whether that emptied it. */
  private fit({ width, height }: HTMLCanvasElement): boolean {
    if (this.canvas.width === width && this.canvas.height === height) return false;
    this.canvas.width = width;
    this.canvas.height = height;
    return true;
  }

  // --- What is being changed --------------------------------------------------------

  private canDraw({ shown }: Live): boolean {
    if (!shown || isDrawable(shown, this.fonts)) return true;
    const fresh = [...new Set(runsOf(shown).flatMap(({ font }) => font ?? []))].filter((id) => !this.askedFonts.has(id) && !this.fonts.get(id));
    if (fresh.length) {
      for (const id of fresh) this.askedFonts.add(id);
      void this.fonts.load(fresh).then(() => this.refresh());
    }
    return false;
  }

  private baseFor({ edits, scale }: View, part: Part): Base {
    const changes = changesOf(edits, part);
    if (this.base?.scale === scale && isEqual(this.base.part, part) && isSameBelow(this.base.changes, changes)) return this.base;
    this.dropBase();
    const base: Base = (this.base = { changes, part, scale, abort: new AbortController() });
    void this.makeBase(base);
    return base;
  }

  /** In the exact picture, markings and frames go along with their text. They stay like that when the typing goes on. */
  private renewBase({ edits, scale }: View): void {
    const old = this.base;
    if (!old?.canvas || old.scale !== scale) return;
    const changes = changesOf(edits, old.part);
    if (isEqual(old.changes, changes) || !isSameBelow(old.changes, changes)) return;
    this.base = { ...old, changes, abort: new AbortController() };
    void this.makeBase(this.base);
  }

  private async makeBase(base: Base): Promise<void> {
    try {
      const { page } = await this.basePage.get(base.changes);
      if (this.base !== base) return;
      const { canvas } = await renderPageToCanvas(page, base.scale / page.userUnit, { canvas: this.makeCanvas(), signal: base.abort.signal });
      if (this.base !== base) {
        releaseCanvas(canvas);
        return;
      }
      if (base.canvas) releaseCanvas(base.canvas);
      base.canvas = canvas;
      // It can differ from the old one anywhere, for example in the frame of a text box.
      this.liveArea = undefined;
      this.refresh();
    } catch (error) {
      // The exact picture takes longer, but it does without this one.
      if (!isCancelled(error)) console.warn('The page cannot be shown without what is being changed.', error);
    }
  }

  private dropBase(): void {
    this.base?.abort.abort();
    if (this.base?.canvas) releaseCanvas(this.base.canvas);
    this.base = undefined;
  }

  private paintLive(base: HTMLCanvasElement, live: Live, scale: number): void {
    const area = areaOf(live, scale);
    const { snapshot } = this;
    if (live.corners && snapshot?.image !== live.part.image) return;
    const isAllNew = this.fit(base) || this.exact !== undefined || !this.liveArea;
    const [x0, y0, x1, y1] = clip(isAllNew ? [0, 0, base.width, base.height] : union(this.liveArea!, area), base);
    const context = context2d(this.canvas);
    context.save();
    context.beginPath();
    context.rect(x0, y0, x1 - x0, y1 - y0);
    context.clip();
    if (x1 > x0 && y1 > y0) context.drawImage(base, x0, y0, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0);
    if (live.shown) drawText(context, live.shown, [scale, 0, 0, scale, NUDGE, NUDGE], this.fonts);
    if (live.corners) drawSnapshot(context, snapshot!, live.corners.map(([x, y]) => [x * scale, y * scale]));
    context.restore();
    this.liveArea = area;
    this.exact = undefined;
    this.options.onPaint?.('live', this.view!.edits);
  }

  /** Keeps how a picture looks, to show it in other places while it is moved. */
  private takeSnapshot({ part: { image }, corners }: Live, scale: number): void {
    if (this.snapshot?.image === image && this.snapshot?.of === this.exact) return;
    this.dropSnapshot();
    const pixels = corners!.map(([x, y]): Point => [x * scale, y * scale]);
    const [x0, y0, x1, y1] = clip(around(pixels), this.canvas);
    if (x1 <= x0 || y1 <= y0) return;
    const canvas = this.makeCanvas();
    canvas.width = x1 - x0;
    canvas.height = y1 - y0;
    context2d(canvas).drawImage(this.canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
    this.snapshot = { image: image!, of: this.exact!, canvas, x: x0, y: y0, corners: pixels };
  }

  private dropSnapshot(): void {
    if (this.snapshot) releaseCanvas(this.snapshot.canvas);
    this.snapshot = undefined;
  }
}

/** Whole pixels around points. */
function around(points: readonly Point[], margin = 0): Rect {
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
  return [Math.floor(Math.min(...xs) - margin), Math.floor(Math.min(...ys) - margin), Math.ceil(Math.max(...xs) + margin), Math.ceil(Math.max(...ys) + margin)];
}

const union = (a: Rect, b: Rect): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const clip = ([x0, y0, x1, y1]: Rect, { width, height }: { width: number; height: number }): Rect => [Math.max(0, x0), Math.max(0, y0), Math.min(width, x1), Math.min(height, y1)];

/** Where something is drawn, with room for letters that reach out of their boxes. */
function areaOf({ shown, corners }: Live, scale: number): Rect {
  if (!shown) return around(corners!.map(([x, y]) => [x * scale, y * scale]), 2);
  const { frame } = shown.layout;
  const place = multiplyMatrix(shown.matrix, [scale, 0, 0, scale, 0, 0]);
  const points = [frame.s0, frame.s1].flatMap((s) => [frame.top, frame.bottom].map((t) => applyMatrix(place, s, t)));
  return around(points, Math.max(...shown.text.styles.map(({ size }) => size)) * scale);
}

function drawSnapshot(context: CanvasRenderingContext2D, { canvas, x, y, corners }: Snapshot, to: readonly Point[]): void {
  const place = ([a, b, , d]: readonly Point[]): Matrix => [b![0] - a![0], b![1] - a![1], d![0] - a![0], d![1] - a![1], a![0], a![1]];
  const back = invertMatrix(place(corners));
  if (!back) return;
  context.save();
  context.setTransform(...multiplyMatrix(back, place(to)));
  context.beginPath();
  for (const [px, py] of corners) context.lineTo(px, py);
  context.closePath();
  context.clip();
  context.drawImage(canvas, x, y);
  context.restore();
}
