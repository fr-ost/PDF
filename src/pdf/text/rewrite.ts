/**
 * Changes text and pictures of a page, or of something above it, inside its
 * own instructions.
 *
 * Text that stays where it is keeps the operator that draws it, byte for byte.
 * Letters that go away are taken out of their strings, and new or moved ones
 * are drawn at the same place of the instructions, so that they are read and
 * copied in the right order. What follows keeps its position and its look.
 */
import { PDFDict, PDFNumber, type PDFDocument, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { getPageGeometry, type Box } from '../engines/geometry';
import { applyMatrix, invertMatrix, multiplyMatrix, transformBox, type Matrix } from '../matrix';
import type { Moved, MovedLetter, PageMoves } from '../notes/follow';
import type { Typeface } from './bundled';
import { BundledFont, type BundledFonts, type WritableFont } from './bundledFonts';
import {
  State, boxOfMatrix, contains, groupsOf, intersect, isUpright, readPageContent,
  type ClipArea, type ContentUnit, type FontStore, type ImageDraw, type MarkedContent, type PageContent, type Paint, type Rule, type Scope, type ShownGlyph, type TextShow,
} from './content';
import { describeBlock, imageId, sourcesOf, visibleBox } from './describe';
import { layoutText, lineWidthOf, type StyledChar, type TextBlock } from './layout';
import { DictToken, NameToken, type ContentOp } from './lexer';
import { isSpace, type Frame, type TextChar } from './lines';
import { HEAVY_OUTLINE, type BlockChange, type BlockEdit, type BlockInfo, type DecorationInfo, type ImageChange, type PageChanges, type StyleInfo } from './model';
import { PdfFont, type EncodedGlyph, type FontGlyph } from './pdfFont';
import { getDict, getNumber, getNumbers, name, rawText } from './pdfObjects';
import { SOFT_HYPHEN, reflow, type Placement } from './reflow';
import type { MarkedPassage } from './structure';
import { StringBuilder, Typesetter, fillOperator } from './typesetting';
import { UnitWriter, copyForm, num, operandText, type FormChange } from './units';

/** Movements smaller than this, in points, are none. */
const STILL = 0.01;

export interface ChangedPage {
  /** Passages with new text that the structure of the document knows about. */
  passages: MarkedPassage[];
  /** For everything that lies above the page and belongs to something on it. */
  moves: PageMoves;
}

/** A page as it was read, and the fonts that its text can use. */
export interface ReadPage {
  content: PageContent;
  typefaces: readonly Typeface[];
}

/** Applies changes to a page. The bundled fonts are written by `bundled.finish` once all pages are done. */
export async function changePage(
  doc: PDFDocument,
  index: number,
  changes: PageChanges,
  fonts: FontStore,
  bundled: BundledFonts,
  /** New pictures that are already part of the document. */
  pictures: ReadonlyMap<string, PDFRef> = new Map(),
  read?: ReadPage,
): Promise<ChangedPage> {
  const { node } = doc.getPage(index);
  const { box } = getPageGeometry(doc.getPage(index));
  const content = read?.content ?? (await readPageContent(doc, index, fonts));
  const blocks = changes.blocks?.length ? layoutText(content, box) : [];
  const rewriter = new SheetRewriter(doc, content, box, fonts, bundled, read?.typefaces ?? typefacesOf([content]));
  const byId = new Map(blocks.map((block) => [block.id, block]));
  for (const change of changes.blocks ?? []) {
    const block = byId.get(change.id);
    if (block) await rewriter.changeBlock(block, change);
  }
  const imageChanges = new Map(changes.images?.map((change) => [change.id, change]));
  for (const image of content.images) {
    const change = imageChanges.get(imageId(image));
    if (change) rewriter.changeImage(image, change, pictures);
  }
  const changed = rewriter.finish();
  if (changed) {
    node.set(name('Contents'), doc.context.register(doc.context.flateStream(changed.bytes)));
    if (changed.resources) node.set(name('Resources'), changed.resources);
    // Previews and private data of other programs still show the old page.
    for (const key of ['Thumb', 'PieceInfo']) node.delete(name(key));
  }
  return { passages: rewriter.changedPassages(node), moves: { letters: () => rewriter.letters(blocks), pictures: rewriter.movedPictures } };
}

/** The fonts of a page and of what lies above it, in the order they appear. */
export function typefacesOf(contents: readonly PageContent[]): Typeface[] {
  const fonts = new Set(contents.flatMap(({ shows }) => shows.flatMap(({ state }) => state.font?.font ?? [])));
  return [...fonts].map(({ key, family, bold, italic, serif, mono }) => ({ id: key, family, bold, italic, serif, mono }));
}

// --- Geometry ---------------------------------------------------------------------------

/** The part of a matrix that does not move: where one unit to the right and one upwards go. */
type Linear = [number, number, number, number];

const linear = (m: Matrix): Linear => [m[0], m[1], m[2], m[3]];
const times = (a: Linear, b: Linear): Linear => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3]];

const areaScale = (m: Matrix): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;

/** The box on the page around a stretch of a line. */
function stretchBox(frame: Frame, s0: number, s1: number, t0: number, t1: number): Box {
  const corners = [frame.toPage(s0, t0), frame.toPage(s1, t0), frame.toPage(s0, t1), frame.toPage(s1, t1)];
  return [Math.min(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), Math.max(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1]))];
}

const moveBox = (box: Box, dx: number, dy: number): Box => [box[0] + dx, box[1] + dy, box[2] + dx, box[3] + dy];

// --- Looks --------------------------------------------------------------------------------

/** How letters are drawn, measured on the page. */
interface Look {
  key: string;
  font: WritableFont;
  /** Where one em along the line and one em upwards go. */
  em: Linear;
  fill: Paint;
  stroke: Paint;
  fillAlpha: number;
  strokeAlpha: number;
  render: number;
  lineWidth: number;
}

const hasOutline = (render: number): boolean => render % 4 === 1 || render % 4 === 2;

function makeLook(look: Omit<Look, 'key'>): Look {
  const paint = ({ ops, unit }: Paint): string => `${ops}@${unit?.id ?? ''}`;
  const outline = hasOutline(look.render) ? [paint(look.stroke), look.strokeAlpha, look.lineWidth.toFixed(3)] : [];
  return { ...look, key: [look.font.key, ...look.em.map((v) => v.toFixed(3)), paint(look.fill), look.fillAlpha, look.render, ...outline].join('|') };
}

function lookOf(show: TextShow): Look {
  const { state, tm } = show;
  const { scale } = state;
  const { font } = state.font!;
  const size = state.size * font.em;
  const m = times(linear(tm), linear(state.ctm));
  const across = font.vertical ? size : size * scale;
  return makeLook({
    font, em: [m[0] * across, m[1] * across, m[2] * size, m[3] * size],
    fill: state.fill, stroke: state.stroke, fillAlpha: state.fillAlpha, strokeAlpha: state.strokeAlpha, render: state.render, lineWidth: lineWidthOf(show),
  });
}

const solid = (css: string): Paint => ({ ops: fillOperator(css), css, isPattern: false, unit: undefined });

/** The same colour for outlines. */
const asStroke = (paint: Paint): Paint => ({ ...paint, ops: new UnitWriter({ id: '', bytes: new Uint8Array(), resources: undefined, ctm: [1, 0, 0, 1, 0, 0] }, undefined as never).paintOps({ ...paint, unit: undefined }, 'stroke', 'fill') });

/** A look with everything changed that differs between two styles. */
function restyled(look: Look, from: StyleInfo, to: StyleInfo, font: WritableFont, keepsColor = false): Look {
  let [ax, ay, bx, by] = look.em;
  if (to.size !== from.size || to.stretch !== from.stretch || to.slant !== from.slant) {
    const width = Math.hypot(ax, ay) || 1;
    const [ux, uy] = [ax / width, ay / width];
    const along = bx * ux + by * uy;
    const [nx, ny] = [bx - along * ux, by - along * uy];
    const height = Math.hypot(nx, ny) || 1;
    const grow = to.size / from.size;
    const newWidth = width * grow * (to.stretch / from.stretch);
    const lean = along + (to.slant - from.slant) * height;
    [ax, ay, bx, by] = [ux * newWidth, uy * newWidth, (nx + ux * lean) * grow, (ny + uy * lean) * grow];
  }
  let { fill, stroke, render, lineWidth } = look;
  lineWidth *= to.size / from.size;
  const isOutlined = render === 2 && stroke.css === fill.css;
  if (to.color !== from.color && !keepsColor) {
    if (render % 4 === 1) stroke = asStroke(solid(to.color));
    else fill = solid(to.color);
    if (isOutlined) stroke = asStroke(fill);
  }
  if (from.heavy && !to.heavy && isOutlined) render = 0;
  if (!from.heavy && to.heavy && render === 0) {
    render = 2;
    stroke = asStroke(fill);
    lineWidth = HEAVY_OUTLINE * to.size;
  }
  const [fillAlpha, strokeAlpha] = to.opacity !== from.opacity ? [to.opacity, to.opacity] : [look.fillAlpha, render === look.render ? look.strokeAlpha : look.fillAlpha];
  return makeLook({ font, em: [ax, ay, bx, by], fill, stroke, fillAlpha, strokeAlpha, render, lineWidth });
}

/** A style of edited text, ready to be drawn. */
interface PreparedStyle {
  info: StyleInfo;
  look: Look;
  font: WritableFont;
  /** The style of the original text it comes from, and how much bigger it is. */
  base: number;
  grow: number;
  /** Further copies of every letter: shadows, or a second print that makes text bold. */
  copies: { ds: number; dt: number; look: Look; show: TextShow }[];
}

// --- Runs ---------------------------------------------------------------------------------

/** A place in the instructions: before glyph `index` of a string, or after its last one. */
interface Slot {
  show: TextShow;
  index: number;
}

const isBefore = (a: Slot, b: Slot): boolean => a.show.order < b.show.order || (a.show.order === b.show.order && a.index < b.index);

interface DrawnGlyph extends Pick<EncodedGlyph, 'code' | 'length' | 'width' | 'text'> {
  /** What the glyph reads when its font does not say so, or says something else. */
  reads?: string | undefined;
}

interface Item {
  look: Look;
  glyph: DrawnGlyph;
  /** Origin along and across the line. */
  s: number;
  t: number;
  /** End of the glyph, for its box. */
  end: number;
  line: number;
  /** Where the original glyph is drawn. */
  slot: Slot | undefined;
}

/** Letters that follow each other on a line and look the same. */
interface Run {
  look: Look;
  items: Item[];
  slot: Slot;
  frame: Frame;
  dx: number;
  dy: number;
}

/** Collects the letters to draw, in reading order, as runs with a place in the instructions. */
class Track {
  readonly runs: Run[] = [];
  private open: Run | undefined;

  constructor(
    private readonly frame: Frame,
    private readonly dx: number,
    private readonly dy: number,
    /** Where new text goes: behind the text that was read last. */
    private cursor: Slot | undefined,
  ) {}

  /** `isSameChar`: together with the glyph before, this one is a letter and its accent. They can begin at any distance. */
  add(item: Item, first: Slot, isSameChar = false): void {
    const last = this.open?.items.at(-1);
    if (last && this.open!.look.key === item.look.key && last.line === item.line && Math.abs(last.t - item.t) < 0.005 && (isSameChar || item.s > last.s - 0.01)) {
      this.open!.items.push(item);
      return;
    }
    const { cursor } = this;
    const slot = item.slot && (!cursor || !isBefore(item.slot, cursor)) ? item.slot : (cursor ?? first);
    this.cursor = slot;
    this.open = { look: item.look, items: [item], slot, frame: this.frame, dx: this.dx, dy: this.dy };
    this.runs.push(this.open);
  }

  /** The original glyph stays: whatever comes next is drawn after it. */
  keep(slot: Slot): void {
    this.open = undefined;
    const after = { show: slot.show, index: slot.index + 1 };
    if (!this.cursor || isBefore(this.cursor, after)) this.cursor = after;
  }

  close(): void {
    this.open = undefined;
  }
}

/** Writes text and keeps track of the drawing state, so that only differences are set and everything can be put back. */
class Pen {
  readonly out: string[] = [];
  private font: WritableFont | undefined;
  private size: number;
  private fill: Paint;
  private stroke: Paint;
  private render: number;
  private lineWidth: number;
  private alpha: [number, number];

  constructor(
    private readonly rewriter: SheetRewriter,
    private readonly writer: UnitWriter,
    private readonly host: State,
  ) {
    this.font = host.font?.font;
    this.size = host.size;
    this.fill = host.fill;
    this.stroke = host.stroke;
    this.render = host.render;
    this.lineWidth = host.lineWidth;
    this.alpha = [host.fillAlpha, host.strokeAlpha];
  }

  private setFont(font: WritableFont, size: number): void {
    if (this.font?.key === font.key && this.size === size) return;
    this.out.push(`${this.writer.nameFor('Font', this.rewriter.fontObject(font), 'UF')} ${num(size)} Tf`);
    [this.font, this.size] = [font, size];
  }

  private setPaint(use: 'fill' | 'stroke', paint: Paint): void {
    if (this[use].ops === paint.ops && this[use].unit === paint.unit) return;
    this.out.push(this.writer.paintOps(paint, use));
    this[use] = paint;
  }

  private setAlpha(fill: number, stroke: number): void {
    if (Math.abs(this.alpha[0] - fill) < 0.002 && Math.abs(this.alpha[1] - stroke) < 0.002) return;
    this.out.push(`${this.writer.nameFor('ExtGState', this.rewriter.alphaState(this.host.ownAlpha(fill), this.host.ownAlpha(stroke)), 'UG')} gs`);
    this.alpha = [fill, stroke];
  }

  private setOutline(render: number, lineWidth: number): void {
    if (hasOutline(render) && Math.abs(this.lineWidth - lineWidth) > 0.001) {
      this.out.push(`${num(lineWidth)} w`);
      this.lineWidth = lineWidth;
    }
    if (this.render !== render) {
      this.out.push(`${render} Tr`);
      this.render = render;
    }
  }

  draw(run: Run): void {
    const { look, items } = run;
    const { ctm, charSpacing, wordSpacing, rise } = this.host;
    const back = invertMatrix(ctm);
    if (!back) return;
    const { em: letters } = look.font;
    const em = times(look.em, linear(back)).map((v) => v / letters) as Linear;
    const width = Math.hypot(em[0], em[1]) || 1;
    const isUsable = this.font?.key === look.font.key && Math.abs(this.size) > 1e-6;
    this.setFont(look.font, isUsable ? this.size : Number(((Math.abs(em[0] * em[3] - em[1] * em[2]) / width) || 1).toPrecision(6)));
    this.setPaint('fill', look.fill);
    if (hasOutline(look.render)) this.setPaint('stroke', look.stroke);
    this.setOutline(look.render, look.lineWidth / areaScale(ctm));
    this.setAlpha(look.fillAlpha, look.strokeAlpha);
    if (look.font instanceof BundledFont) look.font.use(items.map((item) => item.glyph));

    const { vertical } = look.font;
    const { size } = this;
    let scale = vertical ? 1 : this.host.scale;
    if (Math.abs(scale) < 1e-6) {
      scale = 1;
      this.out.push('100 Tz');
    }
    const matrix: Linear = [em[0] / (size * scale), em[1] / (size * scale), em[2] / size, em[3] / size];
    const first = items[0]!;
    const [px, py] = run.frame.toPage(first.s, first.t);
    const [x, y] = applyMatrix(back, px + run.dx, py + run.dy);
    // The origin of the string is not that of the glyph when text is raised or runs downwards.
    const [ox, oy] = vertical ? [-size / 2, rise - 0.88 * size] : [0, rise];
    this.out.push(`${[...matrix, x - ox * matrix[0] - oy * matrix[2], y - ox * matrix[1] - oy * matrix[3]].map(num).join(' ')} Tm`);

    const unit = size * scale;
    const onPage = times(matrix, linear(ctm));
    const perPoint = (vertical ? -1 : Math.sign(unit)) / (vertical ? Math.hypot(onPage[2], onPage[3]) : Math.hypot(onPage[0], onPage[1]));
    const isSimple = !(look.font instanceof BundledFont) && (look.font as PdfFont).kind !== 'composite';
    const strings = new StringBuilder(unit, isSimple, 0.2);
    for (const { s, glyph } of items) {
      strings.moveTo((s - first.s) * perPoint);
      const extra = charSpacing + (glyph.length === 1 && glyph.code === 32 ? wordSpacing : 0);
      strings.add(glyph, glyph.width * letters * unit + extra * scale, glyph.reads);
    }
    this.out.push(...strings.finish());
    if (scale === 1 && !vertical && Math.abs(this.host.scale) < 1e-6) this.out.push(`${num(this.host.scale * 100)} Tz`);
  }

  /** Moves at right angles to the text. Strings do that only in a font for the other direction. */
  moveAcross(distance: number, font: WritableFont, size: number): void {
    this.setFont(font, size);
    const unit = font.vertical ? size : size * this.host.scale;
    if (Math.abs(unit) > 1e-6) this.out.push(`[${num((-distance * 1000) / unit)}] TJ`);
  }

  /** Puts the state back to what the instructions after this expect. */
  restore(): void {
    const { host } = this;
    if (host.font) this.setFont(host.font.font, host.size);
    this.setPaint('fill', host.fill);
    this.setPaint('stroke', host.stroke);
    if (this.lineWidth !== host.lineWidth) this.out.push(`${num(host.lineWidth)} w`);
    this.lineWidth = host.lineWidth;
    if (this.render !== host.render) this.out.push(`${host.render} Tr`);
    this.render = host.render;
    this.setAlpha(host.fillAlpha, host.strokeAlpha);
  }
}

interface ShowPlan {
  dropped: Set<number>;
  inserts: { index: number; run: Run }[];
}

/** A place for complete drawing instructions, and the state there. */
interface Spot {
  insert(text: string): void;
  writer: UnitWriter;
  state: State;
}

/** Where things of a page go when the frame around a text changes. */
export interface Reshaping {
  /** A point of something that can be seen. */
  point(x: number, y: number): readonly [x: number, y: number];
  /** An area that cuts off what is outside. */
  window(box: Box): Box;
}

/** Collects changes of a page, or of a drawing above it, and writes them all at once. */
export class SheetRewriter {
  private readonly writers = new Map<ContentUnit, UnitWriter>();
  private readonly plans = new Map<TextShow, ShowPlan>();
  private readonly removedRules = new Set<Rule>();
  private readonly pageEnd: string[] = [];
  /** See `reshape`, and the drawings that have other edges because of that. */
  private reshaping: Reshaping | undefined;
  private readonly boxes = new Map<ContentUnit, Box>();
  private readonly looks = new Map<TextShow, Look>();
  private readonly alphaStates = new Map<string, PDFRef>();
  private readonly movedLetters = new Map<StyledChar, MovedLetter[]>();
  readonly movedPictures: Moved[] = [];
  private readonly strippedMarks = new Set<MarkedContent>();
  /** Pictures whose own drawing instruction is gone. */
  private readonly lifted: ImageDraw[] = [];
  private readonly typesetter: Typesetter;

  constructor(
    private readonly doc: PDFDocument,
    private readonly content: PageContent,
    /** The box of the page. */
    private readonly box: Box,
    private readonly fonts: FontStore,
    private readonly bundled: BundledFonts,
    typefaces: readonly Typeface[],
  ) {
    this.typesetter = new Typesetter((id) => this.font(id), typefaces);
  }

  // --- Resources ----------------------------------------------------------------------

  private writer(unit: ContentUnit): UnitWriter {
    let writer = this.writers.get(unit);
    if (!writer) this.writers.set(unit, (writer = new UnitWriter(unit, this.doc.context)));
    return writer;
  }

  fontObject(font: WritableFont): PDFObject {
    if (font instanceof BundledFont) return font.object(this.doc.context);
    const { ref, dict } = font as PdfFont;
    return ref ?? dict;
  }

  alphaState(fill: number, stroke: number): PDFRef {
    const key = `${fill}|${stroke}`;
    let ref = this.alphaStates.get(key);
    if (!ref) this.alphaStates.set(key, (ref = this.graphicsState({ ca: PDFNumber.of(fill), CA: PDFNumber.of(stroke) })));
    return ref;
  }

  private graphicsState(entries: Record<string, PDFObject>): PDFRef {
    const dict = PDFDict.withContext(this.doc.context);
    dict.set(name('Type'), name('ExtGState'));
    for (const [key, value] of Object.entries(entries)) dict.set(name(key), value);
    return this.doc.context.register(dict);
  }

  private look(show: TextShow): Look {
    let look = this.looks.get(show);
    if (!look) this.looks.set(show, (look = lookOf(show)));
    return look;
  }

  private async font(id: string): Promise<WritableFont | undefined> {
    return (await this.bundled.get(id)) ?? (await this.fonts.find(id, this.doc));
  }

  private plan(show: TextShow): ShowPlan {
    let plan = this.plans.get(show);
    if (!plan) this.plans.set(show, (plan = { dropped: new Set(), inserts: [] }));
    return plan;
  }

  private drop(char: TextChar): void {
    for (const glyph of char.glyphs) this.plan(glyph.show).dropped.add(glyph.index);
  }

  // --- Text ----------------------------------------------------------------------------

  /** `onPlaced` learns where the text will be before anything of it is written. */
  async changeBlock(block: TextBlock, change: BlockChange, onPlaced?: (placement: Placement) => void): Promise<void> {
    const info = describeBlock(block);
    const sources = sourcesOf(block);
    const letters = sources.flat().filter((char) => char !== undefined);
    const isShown = !change.deleted && !change.isLifted;
    for (const filler of block.fillers ?? []) this.drop(filler);
    if (!isShown) {
      for (const char of letters) {
        this.drop(char);
        for (const rule of [char.underline, char.strike]) if (rule) this.removedRules.add(rule);
      }
    }
    if (change.deleted) {
      for (const char of letters) this.note(block.frame, char);
      return;
    }
    const edit = change.edit ?? { chars: info.chars.map(({ text, style }, from) => ({ text, style, from })), styles: info.styles };
    const styles: PreparedStyle[] = [];
    for (const style of edit.styles) styles.push(await this.prepareStyle(block, info, style, styles.length));
    for (const { text, style } of edit.chars) {
      const { font } = styles[style]!;
      await this.typesetter.prepare(font, text === SOFT_HYPHEN ? '-' : text);
      // All spaces are as wide as the ordinary one.
      if (/^\s+$/u.test(text)) await this.typesetter.prepare(font, ' ');
    }
    const measure = (id: string, text: string): number | undefined => {
      const style = styles.find(({ info: { font } }) => font === id);
      return style && this.typesetter.width(style.font, text);
    };
    const placement = reflow(info, edit, measure, this.box);
    onPlaced?.(placement);
    new BlockWriter(block, info, sources, edit, styles, placement, change.dx ?? 0, change.dy ?? 0, this.typesetter).run({
      drop: (char) => this.drop(char),
      note: (char, after) => this.note(block.frame, char, after),
      place: (run) => isShown && this.placeRun(run),
      look: (show) => this.look(show),
      removeRule: (rule) => this.removedRules.add(rule),
      rule: (show, decoration, opacity, s0, s1, t) => isShown && this.drawRule(block.frame, show, decoration, opacity, s0, s1, t, change.dx ?? 0, change.dy ?? 0),
    });
  }

  private async prepareStyle(block: TextBlock, info: BlockInfo, style: StyleInfo, index: number): Promise<PreparedStyle> {
    const base = Math.min(index < block.styles.length ? index : (style.base ?? 0), block.styles.length - 1);
    const original = block.styles[base]!;
    const from = info.styles[base]!;
    if (index < block.styles.length) {
      return { info: style, look: this.look(original.show), font: original.font, base, grow: 1, copies: original.copies.map((copy) => ({ ...copy, look: this.look(copy.show) })) };
    }
    const font = (style.font === from.font ? undefined : await this.font(style.font)) ?? original.font;
    const grow = style.size / from.size;
    const copies = original.copies.flatMap(({ ds, dt, show }) => {
      const isShadow = show.state.fill.css !== original.fill.css;
      if (!isShadow && from.heavy && !style.heavy) return [];
      return [{ ds: ds * grow, dt: dt * grow, show, look: restyled(this.look(show), from, style, font, isShadow) }];
    });
    // Letters that are printed twice are bold enough.
    const look = restyled(this.look(original.show), from, style, font);
    return { info: style, look, font, base, grow, copies };
  }

  /** Remembers where a letter went, or what took its place, for the links and markings above it. */
  private note(frame: Frame, char: StyledChar, after?: LetterPlace): void {
    if (isSpace(char)) return;
    const { font } = char.glyphs[0]?.show.state.font ?? {};
    const [up, down] = [font?.ascent ?? 0.9, font?.descent ?? -0.22];
    const box = ({ s, t, width, size }: Pick<LetterPlace, 's' | 't' | 'width' | 'size'>): Box => stretchBox(frame, s, s + width, t + down * size, t + up * size);
    const places = this.movedLetters.get(char) ?? [];
    places.push({
      before: box(char),
      after: after && moveBox(box(after), after.dx, after.dy),
      line: after ? `${frame.angle}|${Math.round((after.line + frame.toLine(after.dx, after.dy)[1]) * 10)}` : '',
    });
    this.movedLetters.set(char, places);
  }

  /** All letters of a page, the changed ones and those that are still where they were. */
  letters(blocks: readonly TextBlock[]): MovedLetter[] {
    return blocks.flatMap((block) => block.lines.flatMap(({ chars, t: line }) => chars.flatMap((char) => {
      if (!this.movedLetters.has(char)) this.note(block.frame, char, { ...char, line, dx: 0, dy: 0 });
      return this.movedLetters.get(char) ?? [];
    })));
  }

  private placeRun(run: Run): void {
    const { show, index } = run.slot;
    const visible = run.items.filter((item) => !isSpace(item.glyph));
    const size = Math.hypot(run.look.em[2], run.look.em[3]);
    if (visible[0]) {
      const { t } = visible[0];
      const box = moveBox(stretchBox(run.frame, Math.min(...visible.map(({ s }) => s)), Math.max(...visible.map(({ end }) => end)), t - 0.1 * size, t + 0.6 * size), run.dx, run.dy);
      if (!fits(this.visible(show.state.clip), box, 0.05 * size)) {
        const spot = this.spotOutside(show.state.scope, box, 0.05 * size);
        const pen = new Pen(this, spot.writer, isolated(spot.state));
        pen.draw(run);
        spot.insert(`q BT ${pen.out.join(' ')} ET Q`);
        return;
      }
    }
    this.plan(show).inserts.push({ index, run });
  }

  /** What can be seen where something is clipped, once all frames have moved. */
  private visible(clip: ClipArea | undefined): Box | undefined {
    if (!this.reshaping || !clip) return clip?.box;
    return intersect(this.visible(clip.outer), isUpright(clip.ctm) ? this.reshaping.window(clip.own) : clip.own);
  }

  /** The nearest place after the given scope where nothing cuts off a box, nor its corners if that matters. */
  private spotOutside(scope: Scope, box: Box, tolerance: number, corners = false): Spot {
    for (let at: Scope | undefined = scope; at; at = at.parent) {
      if (!at.end || !at.outer || !fits(this.visible(at.outer.clip), box, tolerance)) continue;
      let { clip } = at.outer;
      while (corners && clip?.isBox) clip = clip.outer;
      if (corners && clip) continue;
      const writer = this.writer(at.unit);
      const { end } = at;
      return { writer, state: at.outer, insert: (text) => writer.insert(end.end, text) };
    }
    const page: ContentUnit = this.content.page;
    const state = new State({ unit: page, parent: undefined, outer: undefined });
    state.ctm = page.ctm;
    return { writer: this.writer(page), state, insert: (text) => void this.pageEnd.push(text) };
  }

  /** Draws an underline or strikethrough after the text it belongs to. */
  private drawRule(frame: Frame, show: TextShow, line: DecorationInfo, opacity: number, s0: number, s1: number, t: number, dx: number, dy: number): void {
    const half = line.thickness / 2;
    const box = moveBox(stretchBox(frame, s0, s1, t + line.offset - half, t + line.offset + half), dx, dy);
    const { end } = show.textObject;
    let spot: Spot;
    if (end && fits(this.visible(show.state.clip), box, 0.5)) {
      const writer = this.writer(show.unit);
      const state = show.state.clone();
      state.ctm = end.ctm;
      spot = { writer, state, insert: (text) => writer.insert(end.op.end, text) };
    } else spot = this.spotOutside(show.state.scope, box, 0.5);
    const back = invertMatrix(spot.state.ctm);
    if (!back) return;
    const corners = [frame.toPage(s0, t + line.offset - half), frame.toPage(s1, t + line.offset - half), frame.toPage(s1, t + line.offset + half), frame.toPage(s0, t + line.offset + half)].map(([x, y]) => applyMatrix(back, x + dx, y + dy));
    const isUpright = Math.abs(corners[0]![1] - corners[1]![1]) + Math.abs(corners[1]![0] - corners[2]![0]) < 1e-4;
    const [a, , c] = corners;
    const path = isUpright
      ? `${[a![0], a![1], c![0] - a![0], c![1] - a![1]].map(num).join(' ')} re`
      : `${corners.map(([x, y], i) => `${num(x)} ${num(y)} ${i ? 'l' : 'm'}`).join(' ')} h`;
    const own = spot.state.ownAlpha(opacity);
    const alpha = Math.abs(spot.state.fillAlpha - opacity) > 0.002 ? `${spot.writer.nameFor('ExtGState', this.alphaState(own, own), 'UG')} gs ` : '';
    spot.insert(`q ${alpha}${solid(line.color).ops} ${path} f Q`);
  }

  // --- Pictures ---------------------------------------------------------------------------

  changeImage(image: ImageDraw, change: ImageChange, pictures: ReadonlyMap<string, PDFRef>): void {
    const { unit, op, state } = image;
    const writer = this.writer(unit);
    const back = invertMatrix(image.matrix);
    if (!back && !change.deleted) return;
    const place = change.matrix ?? image.matrix;
    const move = back && !change.deleted ? multiplyMatrix(back, place) : undefined;
    this.movedPictures.push({ before: visibleBox(image), after: move && transformBox(visibleBox(image), move) });
    if (!move || change.isLifted) {
      this.lifted.push(image);
      writer.replace(op, '');
      return;
    }
    const picture = change.replacement && pictures.get(change.replacement.picture);
    const matrix = picture ? multiplyMatrix(change.replacement!.fit, place) : place;
    const opacity = change.opacity ?? state.fillAlpha;

    const whole = boxOfMatrix(image.matrix);
    const crops: ClipArea[] = [];
    for (let clip = state.clip; clip; clip = clip.outer) if (!clip.isBox || !fits(clip.own, whole, 0.5)) crops.unshift(clip);
    const draw = (target: UnitWriter, at: State): string => {
      const out: string[] = ['q'];
      let ctm = at.ctm;
      // Everything is written in its old coordinates, which move as a whole.
      const enter = (next: Matrix): void => {
        const change = multiplyMatrix(next, invertMatrix(ctm) ?? [1, 0, 0, 1, 0, 0]);
        if (change.some((v, i) => Math.abs(v - (i === 0 || i === 3 ? 1 : 0)) > 1e-9)) out.push(`${change.map(num).join(' ')} cm`);
        ctm = next;
      };
      for (const crop of crops) {
        enter(multiplyMatrix(crop.ctm, move));
        out.push(crop.ops());
      }
      // Outside of a group, the picture needs what the group had.
      const seen = [state, ...groupsOf(state, at.group)];
      const mask = seen.find((from) => from.mask)?.mask;
      if (mask) enter(multiplyMatrix(mask.ctm, move));
      const entries: Record<string, PDFObject> = {};
      const blend = seen.find((from) => from.blend)?.blend;
      if (Math.abs(at.fillAlpha - opacity) > 0.002) entries.ca = PDFNumber.of(at.ownAlpha(opacity));
      if (at.blend !== blend) entries.BM = blend ?? name('Normal');
      if (at.mask || mask) entries.SMask = mask?.object ?? name('None');
      if (Object.keys(entries).length) out.push(`${target.nameFor('ExtGState', this.graphicsState(entries), 'UG')} gs`);
      if (image.isMask && !picture && (at.fill.ops !== state.fill.ops || at.fill.unit !== state.fill.unit)) out.push(target.paintOps(state.fill, 'fill'));
      enter(matrix);
      const object = picture ?? (image.inline ? undefined : getDict(unit.resources, 'XObject')?.get(name(image.name!)));
      out.push(object ? `${target.nameFor('XObject', object, 'UX')} Do` : rawText(unit.bytes.subarray(op.start, op.end)));
      return [...out, 'Q'].join(' ');
    };

    this.lifted.push(image);
    const box = transformBox(visibleBox(image), move);
    if (crops.length === 0 && fits(state.clip?.box, box, 0.5)) {
      writer.replace(op, draw(writer, state));
      return;
    }
    // What crops the picture here stays behind, so it is drawn where nothing does and brings its own crop.
    writer.replace(op, '');
    const spot = this.spotOutside(state.scope, box, 0.5, true);
    spot.insert(draw(spot.writer, spot.state));
  }

  /** Takes pictures that are not drawn any more out of the resources, so that they do not stay in the file. */
  private dropUnused(): void {
    const { units, uses, shows } = this.content;
    if (!this.lifted.length || !uses || shows.some(({ state }) => state.font?.font.borrowsObjects)) return;
    const objectsOf = (unit: ContentUnit): PDFDict | undefined => getDict(unit.resources, 'XObject');
    const left = new Map<PDFDict, Map<string, number>>();
    for (const { unit, name: key } of this.lifted) {
      const objects = objectsOf(unit);
      if (!objects || key === undefined) continue;
      const counts = left.get(objects) ?? new Map(uses.get(objects));
      left.set(objects, counts.set(key, (counts.get(key) ?? 0) - 1));
    }
    for (const [objects, counts] of left) {
      const sharing = units.filter((unit) => objectsOf(unit) === objects).map((unit) => this.writer(unit));
      for (const [key, count] of counts) {
        if (count > 0 || sharing.some((writer) => writer.named.has(`XObject/${key}`))) continue;
        for (const writer of sharing) writer.forget('XObject', key);
      }
    }
  }

  // --- Frames -----------------------------------------------------------------------------

  /** Draws the lines and areas around a text somewhere else, and cuts off there. Has to come before the text. */
  reshape(block: TextBlock, reshaping: Reshaping): void {
    this.reshaping = reshaping;
    const isStill = (from: readonly number[], to: readonly number[]): boolean => from.every((v, i) => Math.abs(v - to[i]!) < STILL);
    /** Corners or other points in the coordinates of a drawing, and where they go. */
    const moved = (ctm: Matrix, points: readonly number[], move: Reshaping['point']): number[] => {
      const back = invertMatrix(ctm);
      const places = Array.from({ length: points.length >> 1 }, (_, i) => applyMatrix(ctm, points[2 * i]!, points[2 * i + 1]!));
      const now = places.map(([x, y]) => move(x, y));
      return !back || isStill(places.flat(), now.flat()) ? [...points] : now.flatMap(([x, y]) => applyMatrix(back, x, y));
    };
    /** Points of something that cuts off go where their part of its box goes. */
    const within = (box: Box): Reshaping['point'] => {
      const now = reshaping.window(box);
      const along = (v: number, axis: 0 | 1): number => now[axis] + (v - box[axis]) * ((now[axis + 2]! - now[axis]) / (box[axis + 2]! - box[axis]) || 0);
      return (x, y) => [along(x, 0), along(y, 1)];
    };
    // Underlines go with their letters.
    const bound = new Set(block.lines.flatMap(({ chars }) => chars.flatMap(({ underline, strike }) => [...(underline?.ops ?? []), ...(strike?.ops ?? [])])));
    for (const { unit, ops, ctm, box, isClip } of this.content.paths) {
      if (!isUpright(ctm)) continue;
      const move = isClip ? within(box) : reshaping.point;
      for (const op of ops) {
        const args = op.args.map(Number);
        if (op.op === 'h' || bound.has(op) || !args.every(Number.isFinite)) continue;
        const [x, y, w, h] = args as [number, number, number, number];
        const before = op.op === 're' ? [x, y, x + w, y + h] : args;
        const after = moved(ctm, before, move);
        if (after.every((v, i) => v === before[i])) continue;
        const now = op.op === 're' ? [after[0]!, after[1]!, after[2]! - after[0]!, after[3]! - after[1]!] : after;
        this.writer(unit).replace(op, `${now.map(num).join(' ')} ${op.op}`);
      }
    }
    for (const unit of this.content.units) {
      const box = unit.parent && isUpright(unit.ctm) ? getNumbers(unit.stream?.dict, 'BBox', 4) : undefined;
      const now = box && moved(unit.ctm, box, within(transformBox(box as Box, unit.ctm)));
      if (now?.some((v, i) => v !== box![i])) this.boxes.set(unit, now as Box);
    }
  }

  // --- Writing ------------------------------------------------------------------------------

  /** The new instructions, and the resources if they changed. Undefined if nothing did. */
  finish(): FormChange | undefined {
    for (const show of this.plans.keys()) for (let mark = show.state.marked; mark; mark = mark.parent) this.stripText(mark);
    // Whatever else could be read only with the help of these marks needs its own.
    for (const show of this.content.shows) {
      const { marked } = show.state;
      if (marked && this.strippedMarks.has(marked) && show.glyphs.some((glyph) => unexplained(glyph) !== undefined)) this.plan(show);
    }
    for (const [show, plan] of this.plans) this.writer(show.unit).replace(show.op, this.rewriteShow(show, plan));
    this.eraseRules();
    this.dropUnused();

    const { context } = this.doc;
    // Forms before the units that draw them.
    for (const unit of [...this.content.units].reverse()) {
      const [writer, box] = [this.writer(unit), this.boxes.get(unit)];
      if (!(writer.isChanged || box) || !unit.parent) continue;
      const { unit: outer, op } = unit.parent;
      const parent = this.writer(outer);
      const copy = copyForm(unit.stream!, { bytes: writer.bytes(), resources: writer.changedResources, box }, context);
      parent.replace(op, `${parent.nameFor('XObject', copy, 'UX')} Do`);
    }

    const page = this.writer(this.content.page);
    if (!page.isChanged && this.pageEnd.length === 0) return undefined;
    let [prefix, suffix] = ['', ''];
    if (this.pageEnd.length) {
      // Text at the end must not inherit anything from the page.
      for (const op of this.content.strayRestores) page.replace(op, '');
      prefix = 'q\n';
      suffix = `\n${this.content.openText ? 'ET ' : ''}${'Q '.repeat(this.content.openScopes + 1)}\n${this.pageEnd.join('\n')}\n`;
    }
    return { bytes: page.bytes(prefix, suffix), resources: page.changedResources };
  }

  /** The operators that draw what is left of a string and what is new in it. */
  private rewriteShow(show: TextShow, plan: ShowPlan): string {
    const { state, tm, tlm, glyphs } = show;
    const { font } = state.font!;
    const { vertical } = font;
    const unit = vertical ? state.size : state.size * state.scale;
    const out: string[] = show.prefix ? [show.prefix] : [];
    const strings = new StringBuilder(unit, font.kind !== 'composite', 0.0005);
    // Where the string starts, seen from the start of its line.
    const back = invertMatrix(tlm);
    const start = back ? applyMatrix(back, tm[4], tm[5]) : [0, 0];
    const [offset, across] = vertical ? [start[1]!, start[0]!] : [start[0]!, start[1]!];
    const turned = Math.abs(across) < 1e-3 ? undefined : this.lastOfOtherDirection(show);
    const pen = new Pen(this, this.writer(show.unit), state);
    const inserts = [...plan.inserts].sort((a, b) => a.index - b.index);
    let next = 0;
    const insertAt = (index: number): void => {
      if (inserts[next]?.index !== index) return;
      out.push(...strings.finish());
      while (inserts[next]?.index === index) pen.draw(inserts[next++]!.run);
      pen.out.push(`${tlm.map(num).join(' ')} Tm`);
      if (turned) pen.moveAcross(across, turned.font!.font, turned.size);
      pen.restore();
      out.push(...pen.out.splice(0));
      strings.startAt(-offset);
    };
    for (const glyph of glyphs) {
      insertAt(glyph.index);
      if (plan.dropped.has(glyph.index)) continue;
      strings.moveTo(glyph.from);
      strings.add(glyph, glyph.to - glyph.from, state.marked?.actualText === undefined ? undefined : unexplained(glyph));
    }
    insertAt(glyphs.length);
    strings.moveTo(show.advance);
    out.push(...strings.finish());
    return out.join(' ');
  }

  /** The last string before this one that runs across it, or down if this one does not. */
  private lastOfOtherDirection(show: TextShow): State | undefined {
    const isOther = ({ unit, order, state }: TextShow): boolean => unit === show.unit && order < show.order && state.font!.font.vertical !== show.state.font!.font.vertical && state.size !== 0;
    return this.content.shows.findLast(isOther)?.state;
  }

  private eraseRules(): void {
    const byPaint = new Map<ContentOp, Rule[]>();
    for (const rule of this.removedRules) byPaint.set(rule.paint, [...(byPaint.get(rule.paint) ?? []), rule]);
    for (const [paint, rules] of byPaint) {
      const writer = this.writer(rules[0]!.unit);
      if (rules.length > rules[0]!.siblings) writer.replace(paint, 'n');
      else for (const op of rules.flatMap((rule) => rule.ops)) writer.replace(op, '');
    }
  }

  /** Files can hold a second version of their text, for reading aloud and copying. It would still show the old text. */
  private stripText(mark: MarkedContent): void {
    if (mark.actualText === undefined || this.strippedMarks.has(mark)) return;
    this.strippedMarks.add(mark);
    const [tag, properties] = mark.op.args;
    const entries: string[] = [];
    if (properties instanceof DictToken) {
      for (const [key, value] of properties.entries) if (!TEXT_COPIES.has(key)) entries.push(`${String(name(key))} ${operandText(value)}`);
    } else if (properties instanceof NameToken) {
      const dict = getDict(getDict(mark.unit.resources, 'Properties'), properties.name);
      for (const [key, value] of dict?.entries() ?? []) if (!TEXT_COPIES.has(key.decodeText()) && !/\d+ \d+ R/.test(String(value))) entries.push(`${String(key)} ${String(value)}`);
    }
    const label = tag instanceof NameToken ? String(name(tag.name)) : '/Span';
    this.writer(mark.unit).replace(mark.op, entries.length ? `${label} <<${entries.join(' ')}>> BDC` : `${label} BMC`);
  }

  /** Passages with new text that the structure of the document knows about. `owner` is what has the instructions. */
  changedPassages(owner: PDFDict): MarkedPassage[] {
    const marks = new Set<MarkedContent>();
    for (const show of this.plans.keys()) for (let mark = show.state.marked; mark; mark = mark.parent) marks.add(mark);
    return [...marks].flatMap(({ unit, mcid }) => {
      const parents = getNumber(unit.stream?.dict ?? owner, 'StructParents');
      return parents === undefined || mcid === undefined ? [] : [{ parents, mcid }];
    });
  }
}

const TEXT_COPIES = new Set(['ActualText', 'Alt', 'E']);

/** What a glyph reads, if that is not what its font says. */
function unexplained(glyph: ShownGlyph): string | undefined {
  return glyph.text === ownGlyph(glyph)?.text ? undefined : glyph.text;
}

/** The glyph as its font describes it. */
function ownGlyph({ code, length, show }: ShownGlyph): FontGlyph | undefined {
  return show.state.font!.font.decode(Uint8Array.from({ length }, (_, i) => Math.floor(code / 256 ** (length - 1 - i)) & 0xff))[0];
}

/** Whether a box can be seen through a clip area. */
const fits = (clip: Box | undefined, box: Box, tolerance: number): boolean => !clip || contains(clip, box, tolerance);

/** State inside a `q BT`: everything is inherited except the things a text object starts anew. */
function isolated(state: State): State {
  const copy = state.clone();
  copy.font = undefined;
  return copy;
}

// --- One block ------------------------------------------------------------------------------

/** Where a letter is now, before its block moves by `dx` and `dy`. */
interface LetterPlace {
  s: number;
  t: number;
  /** The baseline of its line. */
  line: number;
  width: number;
  size: number;
  dx: number;
  dy: number;
}

interface BlockTarget {
  drop(char: StyledChar): void;
  note(char: StyledChar, after?: LetterPlace): void;
  place(run: Run): void;
  look(show: TextShow): Look;
  removeRule(rule: Rule): void;
  rule(show: TextShow, line: DecorationInfo, opacity: number, s0: number, s1: number, t: number): void;
}

/** Decides for every character of a block whether it stays, moves, goes or is new. */
class BlockWriter {
  private readonly sources: (StyledChar | undefined)[];
  private readonly lineOfSource: number[] = [];
  private readonly lineOf: number[] = [];
  private readonly kept = new Set<number>();
  private readonly showOf: (TextShow | undefined)[] = [];
  private readonly frame: Frame;

  constructor(
    block: TextBlock,
    private readonly info: BlockInfo,
    sources: (StyledChar | undefined)[][],
    private readonly edit: BlockEdit,
    private readonly styles: PreparedStyle[],
    private readonly placement: Placement,
    private readonly dx: number,
    private readonly dy: number,
    private readonly typesetter: Typesetter,
  ) {
    this.sources = sources.flat();
    sources.forEach((line, i) => line.forEach(() => this.lineOfSource.push(i)));
    placement.lines.forEach((line, i) => {
      for (let k = line.from; k < line.to; k++) this.lineOf[k] = i;
    });
    this.frame = block.frame;
  }

  run(target: BlockTarget): void {
    const { chars } = this.edit;
    const { dx, dy, frame } = this;
    const start = this.sources.find((char) => char?.glyphs.length)!.glyphs[0]!;
    const first: Slot = { show: start.show, index: start.index };
    const main = new Track(frame, dx, dy, undefined);
    /** Letters that are printed twice. */
    const copiesOf: Track[] = [];
    const copyTrack = (k: number): Track => (copiesOf[k] ??= new Track(frame, dx, dy, undefined));
    const present = new Set(chars.flatMap(({ from }) => from ?? []));
    const heirs = this.heirs(present);

    for (let i = 0; i < chars.length; i++) {
      const char = chars[i]!;
      const line = this.placement.lines[this.lineOf[i]!]!;
      const style = this.styles[char.style]!;
      const source = char.from === undefined ? undefined : this.sources[char.from];
      const original = char.from === undefined ? undefined : this.info.chars[char.from];
      const isOriginal = source !== undefined && char.style === source.style && char.text === original!.text;
      const s = this.placement.s[i]!;
      const t = line.t + (isOriginal ? source.t - this.info.lines[this.lineOfSource[char.from!]!]!.t : style.info.rise);
      const known = source ?? heirs.get(i);
      if (known) target.note(known, { s, t, line: line.t, width: this.placement.width[i]!, size: style.info.size, dx, dy });
      const isDivider = char.text === SOFT_HYPHEN;
      const isDrawn = char.text !== '\n' && (!isDivider || (i === line.to - 1 && line.end === 'hyphen')) && (char.from === undefined || (source?.glyphs.length ?? 0) > 0);
      if (!isDrawn) {
        if (source?.glyphs.length) target.drop(source);
        continue;
      }
      if (isOriginal && !dx && !dy && Math.abs(s - source.s) < STILL && Math.abs(t - source.t) < STILL) {
        this.kept.add(i);
        this.showOf[i] = source.glyphs[0]!.show;
        for (const glyph of source.glyphs) if (!source.copies?.includes(glyph)) main.keep(glyph);
        for (const track of copiesOf) track?.close();
        continue;
      }
      if (source) target.drop(source);
      const lineIndex = this.lineOf[i]!;

      const text = isDivider ? '-' : char.text;
      const found = this.typesetter.get(style.font, text);
      if (source && (isOriginal || style.info.font === this.info.styles[source.style]!.font || (!found && !/^\s+$/u.test(text)))) {
        // The same glyphs, somewhere else or in another look. They stay as well when no other font has the letter.
        const head = source.glyphs[0]!;
        const copies = new Set(source.copies);
        const [s0, t0] = frame.toLine(head.x, head.y);
        const grow = isOriginal ? 1 : style.info.size / this.info.styles[source.style]!.size;
        const lookOfGlyph = (glyph: ShownGlyph): Look | undefined => {
          const own = target.look(glyph.show);
          if (isOriginal) return own;
          const look = glyph === head ? style.look : copies.has(glyph) ? (style.copies.find((copy) => copy.show === glyph.show) ?? style.copies[0])?.look : undefined;
          // Marks can come from another font than their letter.
          if (look?.font === own.font) return look;
          return copies.has(glyph) ? look && makeLook({ ...look, font: own.font }) : restyled(own, this.info.styles[source.style]!, style.info, own.font);
        };
        const itemOf = (glyph: ShownGlyph): Item | undefined => {
          const [gs, gt] = frame.toLine(glyph.x, glyph.y);
          const [at, look] = [s + (gs - s0) * grow, lookOfGlyph(glyph)];
          return look && { look, glyph: this.glyphOf(glyph), s: at, t: t + (gt - t0) * grow, end: at + glyph.width * grow, line: lineIndex, slot: { show: glyph.show, index: glyph.index } };
        };
        // A letter and its accents are read in the order they are drawn.
        const parts = source.glyphs.filter((glyph) => !copies.has(glyph)).sort((a, b) => (isBefore(a, b) ? -1 : 1));
        parts.forEach((glyph, k) => main.add(itemOf(glyph)!, first, k > 0));
        source.glyphs.filter((glyph) => copies.has(glyph)).forEach((glyph, k) => {
          const item = itemOf(glyph);
          if (item) copyTrack(k).add(item, first);
        });
        this.showOf[i] = head.show;
        continue;
      }

      if (!found) continue; // a gap does as well as a space
      const look = found.font === style.font ? style.look : makeLook({ ...style.look, font: found.font });
      const slot = source ? { show: source.glyphs[0]!.show, index: source.glyphs[0]!.index } : undefined;
      let at = s;
      for (const glyph of found.glyphs) {
        const width = glyph.width * style.info.size * style.info.stretch;
        main.add({ look, glyph, s: at, t, end: at + width, line: lineIndex, slot }, first);
        style.copies.forEach((copy, k) =>
          copyTrack(k).add({ look: makeLook({ ...copy.look, font: look.font }), glyph, s: at + copy.ds, t: t + copy.dt, end: at + copy.ds + width, line: lineIndex, slot: undefined }, { show: copy.show, index: 0 }));
        at += width + style.info.spacing;
      }
      this.showOf[i] = main.runs.at(-1)!.slot.show;
    }

    const inherited = new Set(heirs.values());
    this.sources.forEach((source, i) => {
      if (!source || present.has(i)) return;
      target.drop(source);
      if (!inherited.has(source)) target.note(source);
    });
    for (const track of [main, ...copiesOf]) for (const run of track?.runs ?? []) target.place(run);
    this.decorate(target, 'underline', first.show);
    this.decorate(target, 'strike', first.show);
  }

  /** New letters in the place of old ones, and the first of those: they get whatever belongs to it, such as a link. */
  private heirs(present: ReadonlySet<number>): Map<number, StyledChar> {
    const { chars } = this.edit;
    const heirs = new Map<number, StyledChar>();
    let last = -1;
    for (let i = 0; i < chars.length; i++) {
      const { from } = chars[i]!;
      if (from !== undefined) {
        last = from;
        continue;
      }
      let end = i;
      while (end < chars.length && chars[end]!.from === undefined) end++;
      const next = chars[end]?.from ?? this.sources.length;
      const old = this.sources.slice(last + 1, Math.max(last + 1, next)).find((source, k) => source?.glyphs.length && !isSpace(source) && !present.has(last + 1 + k));
      if (old) for (let k = i; k < end; k++) if (!isSpace(chars[k]!)) heirs.set(k, old);
      i = end - 1;
    }
    return heirs;
  }

  private glyphOf(glyph: ShownGlyph): DrawnGlyph {
    const { code, length, text } = glyph;
    return { code, length, text: text ?? '\ufffd', width: ownGlyph(glyph)?.width ?? 0, reads: unexplained(glyph) };
  }

  /** Underlines and strikethroughs: those of untouched text stay, all others are drawn again. */
  private decorate(target: BlockTarget, kind: 'underline' | 'strike', first: TextShow): void {
    const { chars } = this.edit;
    const position = new Map<number, number>();
    chars.forEach((char, i) => char.from !== undefined && position.set(char.from, i));
    const members = new Map<Rule, number[]>();
    this.sources.forEach((source, i) => {
      const rule = source?.[kind];
      if (rule) members.set(rule, [...(members.get(rule) ?? []), i]);
    });
    const intact = new Set<Rule>();
    for (const [rule, sources] of members) {
      const isIntact = !this.dx && !this.dy && sources.every((from) => {
        const at = position.get(from);
        if (at === undefined || chars[at]!.style !== this.sources[from]!.style) return false;
        // Gaps are not drawn, so only their place can tell.
        return this.kept.has(at) || (this.sources[from]!.glyphs.length === 0 && Math.abs(this.placement.s[at]! - this.sources[from]!.s) < STILL);
      });
      if (isIntact) intact.add(rule);
      else target.removeRule(rule);
    }

    for (const line of this.placement.lines) {
      let open: { from: number; to: number; line: DecorationInfo; opacity: number; show: TextShow; key: string } | undefined;
      const close = (): void => {
        if (open && open.to - open.from > 0.1) target.rule(open.show, open.line, open.opacity, open.from, open.to, line.t);
        open = undefined;
      };
      for (let i = line.from; i < line.to; i++) {
        const char = chars[i]!;
        const { info } = this.styles[char.style]!;
        const decoration = info[kind];
        const rule = char.from === undefined ? undefined : this.sources[char.from]?.[kind];
        if (!decoration || char.text === '\n' || (rule && intact.has(rule))) {
          close();
          continue;
        }
        const [s0, s1] = [Math.max(this.placement.s[i]!, line.s0), Math.min(this.placement.s[i]! + this.placement.width[i]!, line.s1)];
        const key = `${decoration.offset.toFixed(2)}|${decoration.thickness.toFixed(2)}|${decoration.color}|${info.opacity}`;
        if (open?.key === key) open.to = Math.max(open.to, s1);
        else {
          close();
          open = { from: s0, to: s1, line: decoration, opacity: info.opacity, show: this.showOf[i] ?? first, key };
        }
      }
      close();
    }
  }
}
