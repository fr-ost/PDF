/**
 * Interprets a page, or something that lies above one and is drawn like it:
 * follows the drawing instructions and reports where every letter, image and
 * thin line ends up, together with the state it is drawn in and the exact
 * operator that draws it. The text editor uses this to know what to change;
 * the instructions themselves stay untouched.
 *
 * Coordinates are in the page's own space ("page space"): points, y up,
 * before the page's /Rotate is applied.
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import type { Box } from '../engines/geometry';
import { applyMatrix, multiplyMatrix, transformBox, type Matrix } from '../matrix';
import type { CMapLoader } from './cmap';
import { DEVICE_SPACES, colorSpace, toHex, type ColorSpace } from './color';
import { ContentReader, DictToken, NameToken, OPERAND_COUNT, StringToken, type ContentOp, type Operand } from './lexer';
import { loadPdfFont, type FontGlyph, type PdfFont } from './pdfFont';
import { asNumber, getArray, getDict, getName, getNumber, getNumbers, lookup, name, rawText, streamBytes } from './pdfObjects';

/** Instructions that can be read and changed: those of a page, or of something above it. */
export interface Sheet {
  readonly bytes: Uint8Array;
  readonly resources: PDFDict | undefined;
  /** Where its own coordinates are on the page. */
  readonly ctm: Matrix;
  /** For what is above a page: the drawing that has the instructions, and its edges, in its own coordinates. */
  readonly drawing?: { stream: PDFStream; box: Box };
}

/** A sequence of instructions: the page itself or a form ("reusable drawing") it uses. */
export interface ContentUnit {
  /** Empty for the page; for forms, the path of draws that leads to them. */
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly resources: PDFDict | undefined;
  /** Where its own coordinates are on the page. */
  readonly ctm: Matrix;
  /** All but pages: the stream. */
  readonly stream?: PDFStream;
  /** Forms only: the instruction that draws it. */
  readonly parent?: { unit: ContentUnit; op: ContentOp; name: string };
}

/** A colour: how the page sets it, and how it looks. */
export interface Paint {
  /** Operators that select this colour again. */
  ops: string;
  css: string;
  isPattern: boolean;
  /** The unit whose resources `ops` refers to; undefined when it refers to none. */
  unit: ContentUnit | undefined;
}

/** What clipping leaves of the page, and the path that cut it last. */
export interface ClipArea {
  /** The box around what is left. */
  box: Box;
  /** The box around this path alone. */
  own: Box;
  /** The path is an upright rectangle, so its box says everything. */
  isBox: boolean;
  /** Coordinates the path is written in. */
  ctm: Matrix;
  /** Instructions that clip to this path again. */
  ops(): string;
  outer: ClipArea | undefined;
}

/** A transparency group, which is put onto the page as a whole. Its contents know nothing about how. */
export interface Group {
  /** Opacity of the group, with those of the groups around it. */
  alpha: number;
  blend: PDFObject | undefined;
  mask: SoftMask | undefined;
  outer: Group | undefined;
}

export interface SoftMask {
  object: PDFObject;
  /** Coordinates it is written in. */
  ctm: Matrix;
}

/** The stretch between a `q` and its `Q`, or one drawing of a form. */
export interface Scope {
  /** The unit that contains the `q` or the drawing instruction. */
  unit: ContentUnit;
  parent: Scope | undefined;
  /** State right after the scope ends; undefined for the page as a whole. */
  outer: State | undefined;
  /** The operator that ends the scope; undefined when the file never closes it. */
  end?: ContentOp;
}

/** The stretch between a `BT` and its `ET`. */
export interface TextObject {
  /** The `ET`, and the transformation in effect after it; undefined when the file never closes it. */
  end?: { op: ContentOp; ctm: Matrix };
}

export interface MarkedContent {
  tag: string;
  mcid: number | undefined;
  /** Text that replaces the drawn text for reading and copying. */
  actualText: string | undefined;
  unit: ContentUnit;
  op: ContentOp;
  parent: MarkedContent | undefined;
  hidden: boolean;
}

export interface FontUse {
  font: PdfFont;
  /** Resource name, and the unit whose resources define it. */
  name: string | undefined;
  unit: ContentUnit;
}

interface Selected {
  space: ColorSpace;
  ops: string;
  unit: ContentUnit | undefined;
}

export class State {
  ctm: Matrix = [1, 0, 0, 1, 0, 0];
  fill: Paint = { ops: '0 g', css: '#000000', isPattern: false, unit: undefined };
  stroke: Paint = { ops: '0 G', css: '#000000', isPattern: false, unit: undefined };
  fillSpace: Selected = { space: DEVICE_SPACES.gray, ops: '', unit: undefined };
  strokeSpace: Selected = { space: DEVICE_SPACES.gray, ops: '', unit: undefined };
  /** Opacities as they are seen on the page, so the groups around count. */
  fillAlpha = 1;
  strokeAlpha = 1;
  group: Group | undefined;
  /** Blend mode, unless it is the normal one. */
  blend: PDFObject | undefined;
  mask: SoftMask | undefined;
  lineWidth = 1;
  font: FontUse | undefined;
  size = 0;
  charSpacing = 0;
  wordSpacing = 0;
  /** Horizontal scaling, 1 = 100 %. */
  scale = 1;
  leading = 0;
  rise = 0;
  render = 0;
  tm: Matrix = [1, 0, 0, 1, 0, 0];
  tlm: Matrix = [1, 0, 0, 1, 0, 0];
  clip: ClipArea | undefined;
  marked: MarkedContent | undefined;

  constructor(public scope: Scope) {}

  /** The drawing depends on more than its own colours. */
  get blended(): boolean {
    return [this, ...groupsOf(this)].some(({ blend, mask }) => blend !== undefined || mask !== undefined);
  }

  /** What an instruction has to write to get an opacity here. */
  ownAlpha(opacity: number): number {
    return Math.min(1, opacity / (this.group?.alpha || 1));
  }

  clone(): State {
    const copy = new State(this.scope);
    Object.assign(copy, this);
    return copy;
  }
}

/** The groups around something, from the inside out, up to but not including `until`. */
export function groupsOf(state: State, until?: Group): Group[] {
  const groups: Group[] = [];
  for (let { group } = state; group && group !== until; group = group.outer) groups.push(group);
  return groups;
}

export type HiddenReason = 'invisible' | 'covered' | 'clipped';

/** One string-showing operator. */
export interface TextShow {
  unit: ContentUnit;
  op: ContentOp;
  /** Position in the drawing order of the page. */
  order: number;
  /** Operators that `'` and `"` imply before the string is shown. */
  prefix: string;
  /** State while the string is shown. */
  state: State;
  /** Text matrix before the first letter, and the matrix of the current line. */
  tm: Matrix;
  tlm: Matrix;
  glyphs: ShownGlyph[];
  /** TJ adjustments: before each glyph, then after the last one. */
  adjust: number[];
  /** Total movement of the text position, in text space. */
  advance: number;
  /** Font size as it appears on the page. */
  size: number;
  /** The BT … ET the string is in. */
  textObject: TextObject;
  hidden: HiddenReason | undefined;
}

export interface ShownGlyph {
  show: TextShow;
  index: number;
  code: number;
  length: number;
  text: string | undefined;
  /** Movement from the start of the string to this glyph and past it, in text space. */
  from: number;
  to: number;
  /** Origin on the page, and the direction and length of the glyph's own width. */
  x: number;
  y: number;
  dx: number;
  dy: number;
  width: number;
}

export interface ImageDraw {
  unit: ContentUnit;
  op: ContentOp;
  order: number;
  /** Maps the unit square to the image's place on the page. */
  matrix: Matrix;
  state: State;
  inline: boolean;
  name: string | undefined;
  stream: PDFStream | undefined;
  pixelWidth: number;
  pixelHeight: number;
  /** A stencil painted with the current colour. */
  isMask: boolean;
  hidden: HiddenReason | undefined;
}

/** A thin straight line or rectangle, which may be an underline or a table border. */
export interface Rule {
  unit: ContentUnit;
  box: Box;
  css: string;
  alpha: number;
  order: number;
  /** The operators that draw only this line. */
  ops: ContentOp[];
  /** The operator that paints it, shared with `siblings` other shapes. */
  paint: ContentOp;
  siblings: number;
}

/** A line or an area of something above a page. */
export interface DrawnPath {
  unit: ContentUnit;
  ops: ContentOp[];
  /** Coordinates it is written in. */
  ctm: Matrix;
  /** Where it is on the page. */
  box: Box;
  isPainted: boolean;
  /** What comes after it can be seen only inside. */
  isClip: boolean;
}

export interface PageContent {
  page: ContentUnit;
  units: ContentUnit[];
  shows: TextShow[];
  images: ImageDraw[];
  rules: Rule[];
  /** All of them for what is above a page, none for pages. */
  paths: DrawnPath[];
  /** What the page leaves unfinished: how many `q` are open at its end, and whether a `BT` is. */
  openScopes: number;
  openText: boolean;
  /** `Q` operators of the page that close nothing. */
  strayRestores: ContentOp[];
  /** The page has more content than the editor can take in. */
  truncated: boolean;
  /** How often each picture or form of a resource dictionary is drawn; undefined when that is not known for sure. */
  uses: ReadonlyMap<PDFDict, ReadonlyMap<string, number>> | undefined;
}

const LIMITS = { depth: 16, units: 2_000, glyphs: 400_000, operators: 3_000_000, thinLine: 8 } as const;

/** Opens each font of a document once. */
export class FontStore {
  private readonly fonts = new Map<string, Promise<PdfFont>>();
  private readonly inlineKeys = new WeakMap<PDFDict, string>();

  constructor(
    private readonly loadCMap: CMapLoader,
    /** What an earlier reading of the document found out, see `usedCodes`. */
    private readonly known: Readonly<Record<string, readonly number[]>> = {},
  ) {}

  get(object: PDFObject | undefined, dict: PDFDict): Promise<PdfFont> {
    const ref = object instanceof PDFRef ? object : undefined;
    const key = ref ? `${ref.objectNumber}.${ref.generationNumber}` : this.inlineKey(dict);
    let font = this.fonts.get(key);
    if (!font) this.fonts.set(key, (font = this.load(key, dict, ref)));
    return font;
  }

  private async load(key: string, dict: PDFDict, ref: PDFRef | undefined): Promise<PdfFont> {
    const font = await loadPdfFont(key, dict, ref, this.loadCMap);
    if (Object.hasOwn(this.known, key)) font.settle(this.known[key]);
    return font;
  }

  /** A font by its key: one that was opened before, or any font object of the document. */
  async find(key: string, doc: PDFDocument): Promise<PdfFont | undefined> {
    const known = this.fonts.get(key);
    const numbers = /^(\d+)\.(\d+)$/.exec(key);
    if (known || !numbers) return known;
    const ref = PDFRef.of(Number(numbers[1]), Number(numbers[2]));
    const dict = doc.context.lookup(ref);
    return dict instanceof PDFDict && getName(dict, 'Type') === 'Font' ? this.get(ref, dict) : undefined;
  }

  /** The codes that settled fonts are known to draw. With them, another store chooses the same codes. */
  async usedCodes(): Promise<Record<string, number[]>> {
    const fonts = await Promise.all(this.fonts.values());
    return Object.fromEntries(fonts.filter((font) => font.isSettled).map((font) => [font.key, font.usedCodes]));
  }

  /** Fonts written directly into the resources are told apart by their content, so the key is the same whenever the file is opened. */
  private inlineKey(dict: PDFDict): string {
    let key = this.inlineKeys.get(dict);
    if (key === undefined) {
      let hash = 0xcbf29ce484222325n;
      for (const c of dict.toString()) hash = ((hash ^ BigInt(c.codePointAt(0)!)) * 0x100000001b3n) & 0xffffffffffffffffn;
      key = `inline-${hash.toString(36)}`;
      this.inlineKeys.set(dict, key);
    }
    return key;
  }
}

/** The page's resources, its own or inherited from the page tree. */
export function pageResources(node: PDFDict): PDFDict | undefined {
  const visited = new Set<PDFDict>();
  for (let at: PDFDict | undefined = node; at && !visited.has(at); at = getDict(at, 'Parent')) {
    visited.add(at);
    const resources = getDict(at, 'Resources');
    if (resources) return resources;
  }
  return undefined;
}

/** All instructions of a page as one stream, the way viewers read them. */
export function pageBytes(doc: PDFDocument, pageIndex: number): Uint8Array {
  const contents = lookup(doc.getPage(pageIndex).node, 'Contents');
  const streams = contents instanceof PDFArray ? Array.from({ length: contents.size() }, (_, i) => contents.lookup(i)) : [contents];
  const parts = streams.flatMap((stream) => (stream instanceof PDFStream ? [streamBytes(stream) ?? new Uint8Array()] : []));
  if (parts.length === 1) return parts[0]!;
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length + 1, 0)).fill(0x0a);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length + 1;
  }
  return joined;
}

export const pageSheet = (doc: PDFDocument, pageIndex: number): Sheet => ({
  bytes: pageBytes(doc, pageIndex),
  resources: pageResources(doc.getPage(pageIndex).node),
  ctm: [1, 0, 0, 1, 0, 0],
});

export async function readSheet(doc: PDFDocument, sheet: Sheet, fonts: FontStore): Promise<PageContent> {
  const { bytes, resources, ctm, drawing } = sheet;
  const page: ContentUnit = { id: '', bytes, resources, ctm, ...(drawing && { stream: drawing.stream }) };
  const interpreter = new Interpreter(page, sheet, fonts, new LayerStates(doc));
  await interpreter.run(page, interpreter.root, 0);
  return interpreter.finish();
}

export const readPageContent = (doc: PDFDocument, pageIndex: number, fonts: FontStore): Promise<PageContent> => readSheet(doc, pageSheet(doc, pageIndex), fonts);

interface Subpath {
  box: Box;
  points: number;
  curved: boolean;
  isRect: boolean;
  ops: ContentOp[];
}

class Interpreter {
  readonly root: State;
  private readonly units: ContentUnit[];
  private readonly shows: TextShow[] = [];
  private readonly images: ImageDraw[] = [];
  private readonly rules: Rule[] = [];
  private readonly paths: DrawnPath[] = [];
  private readonly covers: { box: Box; order: number }[] = [];
  private readonly strayRestores: ContentOp[] = [];
  private order = 0;
  private textObject: TextObject = {};
  private openText = false;
  private openScopes = 0;
  private glyphCount = 0;
  private operatorCount = 0;
  private truncated = false;
  private readonly uses = new Map<PDFDict, Map<string, number>>();
  /** A form that borrows the resources of its page was not looked into. */
  private isUseUnknown = false;

  constructor(
    private readonly page: ContentUnit,
    private readonly sheet: Sheet,
    private readonly fonts: FontStore,
    private readonly layers: LayerStates,
  ) {
    this.units = [page];
    this.root = new State({ unit: page, parent: undefined, outer: undefined });
    this.root.ctm = sheet.ctm;
    if (sheet.drawing) this.root.clip = clipToBox(sheet.drawing.box, sheet.ctm, undefined);
  }

  finish(): PageContent {
    for (const item of [...this.shows, ...this.images]) {
      item.hidden ??= this.hiddenReason(item);
    }
    const { page, units, images, rules, paths, openScopes, openText, strayRestores, truncated } = this;
    const shows = this.shows.filter((show) => show.glyphs.length > 0);
    applyActualText(shows);
    const uses = truncated || this.isUseUnknown ? undefined : this.uses;
    return { page, units, shows, images, rules, paths, openScopes, openText, strayRestores, truncated, uses };
  }

  private hiddenReason(item: TextShow | ImageDraw): HiddenReason | undefined {
    const box = 'glyphs' in item ? showBox(item) : boxOfMatrix(item.matrix);
    if (!box) return undefined;
    const { clip } = item.state;
    if (clip && (isApart(clip.box, box, 0) || isApart(clip.box, box, 1))) return 'clipped';
    if (this.covers.some((cover) => cover.order > item.order && contains(cover.box, box, 1))) return 'covered';
    return undefined;
  }

  async run(unit: ContentUnit, initial: State, depth: number): Promise<void> {
    let state = initial;
    const stack: { state: State; scope: Scope }[] = [];
    let path: Subpath[] = [];
    let clip: string | undefined;
    const reader = new ContentReader(unit.bytes);

    const point = (x: number, y: number): [number, number] => applyMatrix(state.ctm, x, y);
    const extend = (op: ContentOp, coordinates: number[], curved: boolean): void => {
      let current = path.at(-1);
      if (!current) path.push((current = { box: [Infinity, Infinity, -Infinity, -Infinity], points: 0, curved: false, isRect: false, ops: [] }));
      for (let i = 0; i + 1 < coordinates.length; i += 2) {
        grow(current.box, point(coordinates[i]!, coordinates[i + 1]!));
        current.points++;
      }
      current.curved ||= curved;
      current.ops.push(op);
    };

    for (let op = reader.next(); op; op = reader.next()) {
      if (++this.operatorCount > LIMITS.operators || this.glyphCount > LIMITS.glyphs) {
        this.truncated = true;
        return;
      }
      const expected = OPERAND_COUNT[op.op]!;
      if (expected >= 0 && op.args.length < expected) continue; // not enough operands: viewers skip it
      const args = expected >= 0 ? op.args.slice(op.args.length - expected) : op.args;
      const num = (i: number): number => (typeof args[i] === 'number' ? args[i] : 0);
      const nums = (): number[] => args.map((_, i) => num(i));

      switch (op.op) {
        // Graphics state
        case 'q': {
          const scope: Scope = { unit, parent: state.scope, outer: state };
          stack.push({ state, scope });
          state = state.clone();
          state.scope = scope;
          break;
        }
        case 'Q': {
          const saved = stack.pop();
          if (!saved) {
            if (depth === 0) this.strayRestores.push(op);
            break;
          }
          saved.scope.end = op;
          const { marked } = state; // marked content is not part of the graphics state
          state = saved.state.clone();
          state.marked = marked;
          break;
        }
        case 'cm':
          state.ctm = multiplyMatrix(nums() as Matrix, state.ctm);
          break;
        case 'w':
          state.lineWidth = Math.abs(num(0));
          break;
        case 'gs':
          await this.applyGraphicsState(unit, state, args[0]);
          break;

        // Colour
        case 'g': case 'rg': case 'k': case 'G': case 'RG': case 'K': {
          const space = args.length === 1 ? DEVICE_SPACES.gray : args.length === 3 ? DEVICE_SPACES.rgb : DEVICE_SPACES.cmyk;
          const isFill = op.op === op.op.toLowerCase();
          state[isFill ? 'fill' : 'stroke'] = { ops: sliceText(unit, op), css: toHex(space.rgb(nums())), isPattern: false, unit: undefined };
          state[isFill ? 'fillSpace' : 'strokeSpace'] = { space, ops: '', unit: undefined };
          break;
        }
        case 'cs': case 'CS': {
          const spaceName = args[0] instanceof NameToken ? args[0].name : '';
          const space = colorSpace(name(spaceName), unit.resources);
          const isFill = op.op === 'cs';
          const owner = /^Device(Gray|RGB|CMYK)$/.test(spaceName) ? undefined : unit;
          const ops = sliceText(unit, op);
          state[isFill ? 'fillSpace' : 'strokeSpace'] = { space, ops, unit: owner };
          state[isFill ? 'fill' : 'stroke'] = { ops, css: toHex(space.rgb(space.initial)), isPattern: !!space.isPattern, unit: owner };
          break;
        }
        case 'sc': case 'scn': case 'SC': case 'SCN': {
          const isFill = op.op.startsWith('s');
          const { space, ops, unit: owner } = state[isFill ? 'fillSpace' : 'strokeSpace'];
          const isPattern = !!space.isPattern || args.at(-1) instanceof NameToken;
          state[isFill ? 'fill' : 'stroke'] = {
            ops: `${ops}${ops ? ' ' : ''}${sliceText(unit, op)}`,
            css: isPattern ? '#000000' : toHex(space.rgb(args.filter((a) => typeof a === 'number'))),
            isPattern,
            unit: isPattern ? unit : owner,
          };
          break;
        }

        // Paths
        case 'm':
          path.push({ box: [Infinity, Infinity, -Infinity, -Infinity], points: 0, curved: false, isRect: false, ops: [] });
          extend(op, nums(), false);
          break;
        case 'l':
          extend(op, nums(), false);
          break;
        case 'c': case 'v': case 'y':
          extend(op, nums(), true);
          break;
        case 'h':
          path.at(-1)?.ops.push(op);
          break;
        case 're': {
          const [x, y, w, h] = nums() as [number, number, number, number];
          path.push({ box: [Infinity, Infinity, -Infinity, -Infinity], points: 0, curved: false, isRect: true, ops: [] });
          extend(op, [x, y, x + w, y, x + w, y + h, x, y + h], false);
          break;
        }
        case 'W': case 'W*':
          clip = op.op;
          break;
        case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n': {
          this.order++;
          if (op.op !== 'n') this.paintPath(unit, state, op, path);
          if (this.sheet.drawing) for (const { ops, box } of path) this.paths.push({ unit, ops, ctm: state.ctm, box, isPainted: op.op !== 'n', isClip: clip !== undefined });
          if (clip && path.length > 0) state.clip = clipTo(unit, state, path, clip);
          clip = undefined;
          path = [];
          break;
        }
        case 'sh':
          this.order++;
          break;

        // Text state
        case 'BT':
          state.tm = [1, 0, 0, 1, 0, 0];
          state.tlm = [1, 0, 0, 1, 0, 0];
          this.textObject = {};
          this.openText = true;
          break;
        case 'ET':
          if (this.openText) this.textObject.end = { op, ctm: state.ctm };
          this.textObject = {};
          this.openText = false;
          break;
        case 'Tc':
          state.charSpacing = num(0);
          break;
        case 'Tw':
          state.wordSpacing = num(0);
          break;
        case 'Tz':
          state.scale = num(0) / 100;
          break;
        case 'TL':
          state.leading = num(0);
          break;
        case 'Ts':
          state.rise = num(0);
          break;
        case 'Tr':
          state.render = Math.trunc(num(0));
          break;
        case 'Tf': {
          const fontName = args[0] instanceof NameToken ? args[0].name : '';
          state.size = num(1);
          const font = await this.fontByName(unit, fontName);
          state.font = font && { font, name: fontName, unit };
          break;
        }

        // Text position
        case 'Td':
          moveLine(state, num(0), num(1));
          break;
        case 'TD':
          state.leading = -num(1);
          moveLine(state, num(0), num(1));
          break;
        case 'Tm':
          state.tm = nums() as Matrix;
          state.tlm = [...state.tm];
          break;
        case 'T*':
          moveLine(state, 0, -state.leading);
          break;

        // Text
        case 'Tj':
          this.show(unit, state, op, [args[0]!], '');
          break;
        case 'TJ':
          this.show(unit, state, op, Array.isArray(args[0]) ? args[0] : [args[0]!], '');
          break;
        case "'":
          moveLine(state, 0, -state.leading);
          this.show(unit, state, op, [args[0]!], 'T*');
          break;
        case '"':
          state.wordSpacing = num(0);
          state.charSpacing = num(1);
          moveLine(state, 0, -state.leading);
          this.show(unit, state, op, [args[2]!], `${num(0)} Tw ${num(1)} Tc T*`);
          break;

        // Images and forms
        case 'BI':
          this.drawInlineImage(unit, state, op);
          break;
        case 'Do':
          if (args[0] instanceof NameToken) await this.drawObject(unit, state, op, args[0].name, depth);
          break;

        // Marked content
        case 'BMC': case 'BDC':
          state.marked = this.openMarkedContent(unit, state, op, args);
          break;
        case 'EMC':
          if (state.marked?.unit === unit) state.marked = state.marked.parent;
          break;
        default:
          break;
      }
    }
    if (depth === 0) this.openScopes = stack.length;
    else this.openText = false;
  }

  private async fontByName(unit: ContentUnit, fontName: string): Promise<PdfFont | undefined> {
    const fonts = getDict(unit.resources, 'Font');
    const dict = lookup(fonts, fontName);
    return dict instanceof PDFDict ? this.fonts.get(fonts!.get(name(fontName)), dict) : undefined;
  }

  private async applyGraphicsState(unit: ContentUnit, state: State, operand: Operand | undefined): Promise<void> {
    if (!(operand instanceof NameToken)) return;
    const dict = getDict(getDict(unit.resources, 'ExtGState'), operand.name);
    if (!dict) return;
    const around = state.group?.alpha ?? 1;
    const [fillAlpha, strokeAlpha] = [getNumber(dict, 'ca'), getNumber(dict, 'CA')];
    if (fillAlpha !== undefined) state.fillAlpha = fillAlpha * around;
    if (strokeAlpha !== undefined) state.strokeAlpha = strokeAlpha * around;
    state.lineWidth = getNumber(dict, 'LW') ?? state.lineWidth;
    const blend = lookup(dict, 'BM');
    const mask = lookup(dict, 'SMask');
    if (blend) state.blend = blend instanceof PDFName && ['Normal', 'Compatible'].includes(blend.decodeText()) ? undefined : dict.get(name('BM'));
    if (mask) state.mask = mask instanceof PDFDict ? { object: dict.get(name('SMask'))!, ctm: state.ctm } : undefined;
    const font = getArray(dict, 'Font');
    if (font && font.size() >= 2) {
      const fontDict = font.lookup(0);
      if (fontDict instanceof PDFDict) state.font = { font: await this.fonts.get(font.get(0), fontDict), name: undefined, unit };
      state.size = asNumber(font.lookup(1)) ?? state.size;
    }
  }

  // --- Text ------------------------------------------------------------------------

  private show(unit: ContentUnit, state: State, op: ContentOp, items: readonly Operand[], prefix: string): void {
    const use = state.font;
    if (!use) return;
    const { size, charSpacing, wordSpacing, scale } = state;
    const { vertical } = use.font;
    const full = multiplyMatrix(state.tm, state.ctm);
    const horizontal: [number, number] = [full[0], full[1]];
    const upward: [number, number] = [full[2], full[3]];
    const across = Math.hypot(...horizontal) || 1e-9;
    const show: TextShow = {
      unit,
      op,
      order: this.order++,
      prefix,
      state: state.clone(),
      tm: state.tm,
      tlm: state.tlm,
      glyphs: [],
      adjust: [],
      advance: 0,
      // Height of the letters, measured at right angles to the line.
      size: Math.abs(size * use.font.em * (horizontal[0] * upward[1] - horizontal[1] * upward[0])) / across,
      textObject: this.textObject,
      hidden: state.render === 3 || state.render === 7 ? 'invisible' : undefined,
    };
    const hiddenLayer = state.marked?.hidden ?? false;
    let position = 0;
    let adjust = 0;
    const horizontalScale = vertical ? 1 : scale;

    const place = (glyph: FontGlyph): void => {
      const isWordSpace = glyph.length === 1 && glyph.code === 32;
      const own = glyph.width * use.font.em * size * horizontalScale;
      const next = position + own + (charSpacing + (isWordSpace ? wordSpacing : 0)) * horizontalScale;
      const direction = vertical ? upward : horizontal;
      // Vertical glyphs hang below their origin, centred on the line.
      const side = vertical ? -size / 2 : 0;
      const up = (vertical ? position - 0.88 * size : 0) + state.rise;
      const along = vertical ? side : position;
      show.glyphs.push({
        show,
        index: show.glyphs.length,
        code: glyph.code,
        length: glyph.length,
        text: glyph.text,
        from: position,
        to: next,
        x: along * full[0] + up * full[2] + full[4],
        y: along * full[1] + up * full[3] + full[5],
        dx: own * direction[0],
        dy: own * direction[1],
        width: Math.abs(own) * Math.hypot(...direction),
      });
      show.adjust.push(adjust);
      adjust = 0;
      position = next;
      if (!hiddenLayer) use.font.markUsed(glyph.code);
    };

    for (const item of items) {
      if (typeof item === 'number') {
        adjust += item;
        position -= (item / 1000) * size * horizontalScale;
      } else if (item instanceof StringToken) {
        for (const glyph of use.font.decode(item.bytes)) place(glyph);
      }
    }
    show.adjust.push(adjust);
    show.advance = position;
    state.tm = translate(state.tm, vertical ? 0 : position, vertical ? position : 0);
    this.glyphCount += show.glyphs.length;
    if (!hiddenLayer) this.shows.push(show);
  }

  // --- Paths -------------------------------------------------------------------------

  private paintPath(unit: ContentUnit, state: State, op: ContentOp, path: Subpath[]): void {
    const strokes = /^[SsBb]/.test(op.op);
    const fills = !/^[Ss]$/.test(op.op);
    const opaque = state.fillAlpha >= 0.99 && !state.blended && !state.fill.isPattern;
    if (state.marked?.hidden) return;
    for (const part of path) {
      const [x0, y0, x1, y1] = part.box;
      if (fills && part.isRect && opaque) this.covers.push({ box: part.box, order: this.order });
      if (part.curved || part.points < 2) continue;
      let box = part.box;
      if (!fills) {
        if (Math.min(x1 - x0, y1 - y0) > 0.1) continue; // a stroked shape, not a straight line
        const half = (state.lineWidth * Math.sqrt(Math.abs(state.ctm[0] * state.ctm[3] - state.ctm[1] * state.ctm[2]))) / 2;
        box = x1 - x0 >= y1 - y0 ? [x0, y0 - half, x1, y1 + half] : [x0 - half, y0, x1 + half, y1];
      } else if (strokes) continue;
      const thickness = Math.min(box[2] - box[0], box[3] - box[1]);
      const length = Math.max(box[2] - box[0], box[3] - box[1]);
      if (thickness > LIMITS.thinLine || length < thickness * 1.5 || length < 1) continue;
      const paint = fills ? state.fill : state.stroke;
      this.rules.push({
        unit, box, css: paint.css, alpha: fills ? state.fillAlpha : state.strokeAlpha, order: this.order, ops: part.ops, paint: op, siblings: path.length - 1,
      });
    }
  }

  // --- Images and forms ------------------------------------------------------------------

  private drawInlineImage(unit: ContentUnit, state: State, op: ContentOp): void {
    const entries = op.args[0] instanceof DictToken ? op.args[0].entries : new Map<string, Operand>();
    const read = (short: string, long: string): Operand | undefined => entries.get(short) ?? entries.get(long);
    const size = (value: Operand | undefined): number => (typeof value === 'number' ? value : 1);
    const order = this.order++;
    if (state.marked?.hidden) return;
    this.images.push({
      unit, op, order, matrix: state.ctm, state: state.clone(), inline: true, name: undefined, stream: undefined,
      pixelWidth: size(read('W', 'Width')), pixelHeight: size(read('H', 'Height')), isMask: read('IM', 'ImageMask') === true, hidden: undefined,
    });
  }

  private async drawObject(unit: ContentUnit, state: State, op: ContentOp, objectName: string, depth: number): Promise<void> {
    const objects = getDict(unit.resources, 'XObject');
    const stream = lookup(objects, objectName);
    if (!objects || !(stream instanceof PDFStream)) return;
    const { dict } = stream;
    const uses = this.uses.get(objects) ?? new Map<string, number>();
    this.uses.set(objects, uses.set(objectName, (uses.get(objectName) ?? 0) + 1));
    const subtype = getName(dict, 'Subtype');
    if (state.marked?.hidden || this.layers.isOff(dict.get(name('OC')), dict)) {
      if (subtype !== 'Image' && !getDict(dict, 'Resources')) this.isUseUnknown = true;
      return;
    }
    if (subtype === 'Image') {
      const order = this.order++;
      const isMask = String(lookup(dict, 'ImageMask')) === 'true';
      this.images.push({
        unit, op, order, matrix: state.ctm, state: state.clone(), inline: false, name: objectName, stream,
        pixelWidth: getNumber(dict, 'Width') ?? 1, pixelHeight: getNumber(dict, 'Height') ?? 1, isMask, hidden: undefined,
      });
      const isOpaque = !isMask && !lookup(dict, 'SMask') && !lookup(dict, 'Mask') && state.fillAlpha >= 0.99 && !state.blended;
      if (isOpaque && isUpright(state.ctm)) this.covers.push({ box: intersect(state.clip?.box, boxOfMatrix(state.ctm)), order });
      return;
    }
    const isForm = subtype === 'Form' || lookup(dict, 'BBox') !== undefined;
    if (!isForm || depth >= LIMITS.depth || this.units.length >= LIMITS.units) {
      if (isForm) this.truncated = true;
      return;
    }
    const bytes = streamBytes(stream);
    if (!bytes) return;
    const matrix = getNumbers(dict, 'Matrix', 6) as Matrix | undefined;
    const form: ContentUnit = {
      id: `${unit.id}${unit.id ? '/' : ''}${op.start}`,
      bytes,
      resources: getDict(dict, 'Resources') ?? unit.resources,
      ctm: matrix ? multiplyMatrix(matrix, state.ctm) : state.ctm,
      stream,
      parent: { unit, op, name: objectName },
    };
    this.units.push(form);
    const inner = state.clone();
    inner.scope = { unit, parent: state.scope, outer: state.clone(), end: op };
    if (getName(getDict(dict, 'Group'), 'S') === 'Transparency') {
      const { fillAlpha: alpha, blend, mask, group: outer } = state;
      Object.assign(inner, { fillAlpha: alpha, strokeAlpha: alpha, blend: undefined, mask: undefined, group: { alpha, blend, mask, outer } });
    }
    inner.ctm = form.ctm;
    const bbox = getNumbers(dict, 'BBox', 4) as Box | undefined;
    if (bbox) inner.clip = clipToBox(bbox, inner.ctm, state.clip);
    await this.run(form, inner, depth + 1);
  }

  private openMarkedContent(unit: ContentUnit, state: State, op: ContentOp, args: readonly Operand[]): MarkedContent {
    const tag = args[0] instanceof NameToken ? args[0].name : '';
    const properties = args[1];
    let mcid: number | undefined;
    let actualText: string | undefined;
    let hidden = state.marked?.hidden ?? false;
    if (properties instanceof DictToken) {
      const id = properties.entries.get('MCID');
      const text = properties.entries.get('ActualText');
      if (typeof id === 'number') mcid = id;
      if (text instanceof StringToken) actualText = decodeTextString(text.bytes);
    } else if (properties instanceof NameToken) {
      const all = getDict(unit.resources, 'Properties');
      const dict = getDict(all, properties.name);
      mcid = getNumber(dict, 'MCID');
      const text = lookup(dict, 'ActualText');
      if (text instanceof PDFString || text instanceof PDFHexString) actualText = text.decodeText();
      if (tag === 'OC' && dict) hidden ||= this.layers.isOff(all!.get(name(properties.name)), dict);
    }
    return { tag, mcid, actualText, unit, op, parent: state.marked, hidden };
  }
}

/** The clipping that a path adds to what is there. */
function clipTo(unit: ContentUnit, state: State, path: readonly Subpath[], operator: string): ClipArea {
  const { ctm, clip: outer } = state;
  const own: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const part of path) {
    grow(own, [part.box[0], part.box[1]]);
    grow(own, [part.box[2], part.box[3]]);
  }
  const ops = (): string => `${path.flatMap((part) => part.ops.map((op) => sliceText(unit, op))).join(' ')} ${operator} n`;
  return { box: intersect(outer?.box, own), own, isBox: isBoxPath(path, own, ctm), ctm, ops, outer };
}

function clipToBox(box: Box, ctm: Matrix, outer: ClipArea | undefined): ClipArea {
  const own = transformBox(box, ctm);
  const [x0, y0, x1, y1] = box;
  return { box: intersect(outer?.box, own), own, isBox: isUpright(ctm), ctm, ops: () => `${x0} ${y0} ${x1 - x0} ${y1 - y0} re W n`, outer };
}

/** Whether a path is one upright rectangle, however it is written. */
function isBoxPath(path: readonly Subpath[], [x0, y0, x1, y1]: Box, ctm: Matrix): boolean {
  const [part, more] = path.filter(({ points }) => points > 1);
  if (!part || more || part.curved) return false;
  if (part.isRect) return isUpright(ctm);
  if (part.points < 4 || part.points > 5) return false;
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.05;
  return part.ops.every(({ op, args }) => {
    if (op === 'h') return true;
    const [x, y] = applyMatrix(ctm, Number(args.at(-2)), Number(args.at(-1)));
    return (near(x, x0) || near(x, x1)) && (near(y, y0) || near(y, y1));
  });
}

/** Whether a matrix keeps horizontal and vertical lines horizontal and vertical. */
export const isUpright = ([a, b, c, d]: Matrix): boolean => Math.abs(b) + Math.abs(c) < 0.01 || Math.abs(a) + Math.abs(d) < 0.01;

/** Which optional layers a document shows when it is opened. */
class LayerStates {
  private readonly off = new Set<string>();
  private readonly on = new Set<string>();
  private readonly offByDefault: boolean;

  constructor(doc: PDFDocument) {
    const config = getDict(getDict(doc.catalog, 'OCProperties'), 'D');
    this.offByDefault = getName(config, 'BaseState') === 'OFF';
    for (const [key, set] of [['OFF', this.off], ['ON', this.on]] as const) {
      const list = getArray(config, key);
      for (let i = 0; list && i < list.size(); i++) set.add(String(list.get(i)));
    }
  }

  /** `object` is a layer or a membership dictionary; `dict` is where it is attached. */
  isOff(object: PDFObject | undefined, dict: PDFDict): boolean {
    if (!object) return false;
    const target = object instanceof PDFRef ? dict.context.lookup(object) : object;
    if (!(target instanceof PDFDict)) return false;
    if (getName(target, 'Type') !== 'OCMD') return this.layerOff(object);
    const members = target.get(name('OCGs'));
    const list = target.lookup(name('OCGs'));
    const states = list instanceof PDFArray ? Array.from({ length: list.size() }, (_, i) => this.layerOff(list.get(i))) : members ? [this.layerOff(members)] : [];
    if (states.length === 0) return false;
    switch (getName(target, 'P')) {
      case 'AllOn':
        return states.some((off) => off);
      case 'AnyOff':
        return !states.some((off) => off);
      case 'AllOff':
        return !states.every((off) => off);
      default:
        return states.every((off) => off);
    }
  }

  private layerOff(ref: PDFObject): boolean {
    const key = String(ref);
    return this.off.has(key) || (this.offByDefault && !this.on.has(key));
  }
}

// --- Helpers -----------------------------------------------------------------------------


export const sliceText = (unit: ContentUnit, op: { start: number; end: number }): string => rawText(unit.bytes.subarray(op.start, op.end));

/** Moves a matrix by a distance in its own coordinates. */
export const translate = (m: Matrix, x: number, y: number): Matrix => [m[0], m[1], m[2], m[3], x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5]];

function moveLine(state: State, x: number, y: number): void {
  state.tlm = translate(state.tlm, x, y);
  state.tm = [...state.tlm];
}

function grow(box: Box, [x, y]: readonly [number, number]): void {
  box[0] = Math.min(box[0], x);
  box[1] = Math.min(box[1], y);
  box[2] = Math.max(box[2], x);
  box[3] = Math.max(box[3], y);
}

export function intersect(a: Box | undefined, b: Box): Box {
  if (!a) return [...b];
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  return [x0, y0, Math.max(x0, Math.min(a[2], b[2])), Math.max(y0, Math.min(a[3], b[3]))];
}

/** Whether two boxes have nothing in common along an axis. A mark that has no width of its own can still be inside. */
function isApart(a: Box, b: Box, axis: 0 | 1): boolean {
  const common = Math.min(a[axis + 2]!, b[axis + 2]!) - Math.max(a[axis]!, b[axis]!);
  return common < 0 || (common === 0 && b[axis]! < b[axis + 2]!);
}

export const contains = (outer: Box, inner: Box, tolerance = 0): boolean =>
  outer[0] <= inner[0] + tolerance && outer[1] <= inner[1] + tolerance && outer[2] >= inner[2] - tolerance && outer[3] >= inner[3] - tolerance;

export const boxOfMatrix = (m: Matrix): Box => transformBox([0, 0, 1, 1], m);

/** Rough area of a string: from its first to its last letter, with the height of the font. */
function showBox(show: TextShow): Box | undefined {
  const first = show.glyphs[0];
  const last = show.glyphs.at(-1);
  if (!first || !last) return undefined;
  const { font } = show.state.font!;
  const length = Math.hypot(first.dx, first.dy) || 1;
  // Unit vector pointing up from the baseline.
  const [ux, uy] = [-first.dy / length, first.dx / length];
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of [[first.x, first.y], [last.x + last.dx, last.y + last.dy]] as const) {
    for (const h of [font.ascent * 0.75, font.descent * 0.5]) grow(box, [x + ux * h * show.size, y + uy * h * show.size]);
  }
  return box;
}

/** Some files say what a stretch of glyphs reads, which is more reliable than what each glyph stands for. */
function applyActualText(shows: readonly TextShow[]): void {
  const parts = new Map<MarkedContent, ShownGlyph[]>();
  for (const show of shows) {
    const { marked } = show.state;
    if (marked?.actualText === undefined) continue;
    const glyphs = parts.get(marked);
    if (glyphs) glyphs.push(...show.glyphs);
    else parts.set(marked, [...show.glyphs]);
  }
  for (const [{ actualText }, glyphs] of parts) {
    const text = [...actualText!.normalize('NFC')];
    if (/[\u0590-\u08ff]/.test(actualText!)) continue; // drawn in another order than it is read
    if (text.length === glyphs.length) glyphs.forEach((glyph, i) => (glyph.text = text[i]!));
    else if (glyphs.length === 1 && text.length > 0 && text.length <= 8) glyphs[0]!.text = text.join('');
    // A hyphen that is not part of the text only divides a word.
    else if (glyphs.length === 1 && text.length === 0 && /^[-\u2010]$/.test(glyphs[0]!.text ?? '')) glyphs[0]!.text = '\u00ad';
  }
}

/** Text strings are UTF-16BE or UTF-8 with a byte order mark, otherwise PDFDocEncoding. */
function decodeTextString(bytes: Uint8Array): string {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(bytes.subarray(3));
  const text = PDFHexString.fromBytes(bytes).decodeText();
  // Byte AD is undefined there, but files use it for the soft hyphen it is in Latin-1.
  return text.length === bytes.length ? Array.from(bytes, (b, i) => (b === 0xad ? '\u00ad' : text[i]!)).join('') : text;
}
