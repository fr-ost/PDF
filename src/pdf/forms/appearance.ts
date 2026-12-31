/** Draws answers: the letters of a text, the chosen lines of a list, and marks in boxes. */
import { PDFDict, PDFName, type PDFDocument, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { BundledFont, type BundledFonts, type WritableFont } from '../text/bundledFonts';
import { ContentReader, NameToken } from '../text/lexer';
import { getArray, getDict, getName, getNumbers, getStream, name, rawText, streamBytes } from '../text/pdfObjects';
import { Typesetter } from '../text/typesetting';
import { num, stringOperand } from '../text/units';
import type { FormReader, PageWidget } from './fields';
import { isRightToLeft, isWrittenInRed, layoutAnswer, shownText, type AnswerFont } from './layout';
import type { FieldValue } from './model';

/** Operators that leave something on the page, other than text. */
const PAINTS = new Set(['f', 'F', 'f*', 'B', 'B*', 'b', 'b*', 'S', 's', 'sh', 'Do', 'EI']);
/** Drawings whose size differs by less than this belong to the field as it is now. */
const SAME_SIZE = 0.6;
/** Behind the chosen lines of a list, as in Acrobat. */
const MARKED = '0.6 0.75686 0.8549 rg';
const RED = '1 0 0 rg';

/** A name as it is stored in the document, where # has a meaning. */
export const stateName = (state: string): PDFName => PDFName.of(state.replaceAll('#', '#23'));

const paint = (components: readonly number[]): string => `${components.map(num).join(' ')} ${components.length === 1 ? 'g' : components.length === 3 ? 'rg' : 'k'}`;

/** The marks for boxes, by their letter in the font that forms use for them. They fill a square from -1 to 1. */
const CIRCLE = 'M0.55 0 C0.55 0.304 0.304 0.55 0 0.55 C-0.304 0.55 -0.55 0.304 -0.55 0 C-0.55 -0.304 -0.304 -0.55 0 -0.55 C0.304 -0.55 0.55 -0.304 0.55 0';
const MARKS: Readonly<Record<string, { path: string; isLine?: boolean }>> = {
  '4': { path: 'M-0.84 -0.1 L-0.24 -0.7 L0.84 0.7', isLine: true },
  '8': { path: 'M-0.72 0.72 L0.72 -0.72 M0.72 0.72 L-0.72 -0.72', isLine: true },
  l: { path: CIRCLE },
  u: { path: 'M0 0.8 L0.8 0 L0 -0.8 L-0.8 0' },
  n: { path: 'M-0.6 -0.6 L0.6 -0.6 L0.6 0.6 L-0.6 0.6' },
  H: { path: `M${Array.from({ length: 10 }, (_, i) => [i % 2 ? 0.36 : 0.9, (i * Math.PI) / 5] as const).map(([r, a]) => `${num(r * Math.sin(a))} ${num(r * Math.cos(a))}`).join(' L')}` },
};

/** Operators for a path around a point. */
const pathAround = (path: string, x: number, y: number, radius: number): string =>
  path.replace(/([MLC])([^MLC]+)/g, (_, letter: string, points: string) => `${points.trim().split(/\s+/).map((v, i) => num((i % 2 ? y : x) + Number(v) * radius)).join(' ')} ${letter.toLowerCase()} `);

interface Kept {
  content: string;
  resources: PDFDict | undefined;
  matrix: number[] | undefined;
}

export class AnswerPainter {
  /** Letters that could not be drawn. */
  readonly missing = new Set<string>();
  private readonly setters = new Map<WritableFont, Typesetter>();

  constructor(
    private readonly doc: PDFDocument,
    private readonly reader: FormReader,
    private readonly bundled: BundledFonts,
  ) {}

  /**
   * What a widget needs to show an answer: its drawings (/AP) and, for boxes, which one is seen (/AS).
   * `isNew`: nothing of what the form has drawn itself stays.
   */
  async draw(widget: PageWidget, value: FieldValue, isNew = false): Promise<Record<string, PDFObject>> {
    if (!widget.isBox) return { AP: this.doc.context.obj({ N: await this.answer(widget, value, isNew) }) };
    const isOn = value[0] === widget.state;
    const on = stateName(widget.state);
    const AS = isOn ? on : PDFName.of('Off');
    const drawings = getDict(widget.dict, 'AP');
    const normal = getDict(drawings, 'N');
    if (!isNew && (getStream(normal, widget.state) || !isOn)) return { AS };
    const copy = (dict: PDFDict | undefined): PDFDict => (!isNew && dict?.clone(this.doc.context)) || PDFDict.withContext(this.doc.context);
    const states = copy(normal);
    states.set(on, await this.box(widget, true));
    if (!states.has(PDFName.of('Off'))) states.set(PDFName.of('Off'), await this.box(widget, false));
    const AP = copy(drawings);
    AP.set(PDFName.of('N'), states);
    return { AP, AS };
  }

  private async answer(widget: PageWidget, value: FieldValue, isNew: boolean): Promise<PDFRef> {
    const [width, height] = sizeOf(widget);
    const { field, look } = await this.reader.describe(widget);
    const { font: own, key, object, colorOps: usual } = await this.reader.style(widget);
    const colorOps = isWrittenInRed(field, value) ? RED : usual;
    const face = (await this.bundled.get(look.font))!;
    const isUsable = object !== undefined;
    const base: WritableFont = isUsable ? own : face;
    const setter = this.setters.get(base) ?? new Typesetter(async (id) => (id === own.key ? own : this.bundled.get(id)), isUsable ? [{ id: own.key, family: own.family, bold: own.bold, italic: own.italic, serif: own.serif, mono: own.mono }] : []);
    this.setters.set(base, setter);
    const said = [shownText(field, value), ...(field.isList ? field.options! : []).map(({ label }) => label)].join(' ');
    for (const letter of new Set(said)) if (!isRightToLeft(letter)) await setter.prepare(base, letter);
    const letters: AnswerFont = { width: (text) => [...text].reduce((sum, letter) => sum + (setter.width(base, letter) ?? 0), 0), ascent: face.ascent, descent: face.descent };

    const { size, lines, marked } = layoutAnswer(field, look, width, height, value, letters);
    const fonts = new Map<WritableFont, string>();
    const nameOf = (font: WritableFont): string => {
      if (!fonts.has(font)) fonts.set(font, font === own ? key : `UF${fonts.size + 1}`);
      return fonts.get(font)!;
    };
    const out = marked.map((area) => `${MARKED} ${area.map(num).join(' ')} re f`);
    for (const { text, x, y } of lines) {
      let at = x;
      let run: { font: WritableFont; x: number; codes: { code: number; length: number }[] } | undefined;
      const finish = (): void => {
        if (run?.codes.length) out.push(`BT ${String(name(nameOf(run.font)))} ${num(size)} Tf ${colorOps} 1 0 0 1 ${num(run.x)} ${num(y)} Tm ${stringOperand(run.codes, run.font === own && own.kind === 'simple')} Tj ET`);
        run = undefined;
      };
      for (const letter of text) {
        const found = setter.get(base, letter);
        if (!found) {
          this.missing.add(letter);
          continue;
        }
        if (run?.font !== found.font) finish();
        run ??= { font: found.font, x: at, codes: [] };
        run.codes.push(...found.glyphs);
        if (found.font instanceof BundledFont) found.font.use(found.glyphs);
        at += found.glyphs.reduce((sum, glyph) => sum + glyph.width, 0) * size;
      }
      finish();
    }

    const kept = isNew ? undefined : this.keep(widget, width, height);
    const edge = widget.border;
    const inside = [edge, edge, Math.max(0, width - 2 * edge), Math.max(0, height - 2 * edge)].map(num).join(' ');
    const content = [kept ? `q ${kept.content} Q` : this.frame(widget, width, height), '/Tx BMC', ...(out.length ? [`q ${inside} re W n`, ...out, 'Q'] : []), 'EMC'].filter(Boolean).join('\n');
    const resources = kept?.resources?.clone(this.doc.context) ?? PDFDict.withContext(this.doc.context);
    const list = PDFDict.withContext(this.doc.context);
    for (const [font, id] of fonts) list.set(name(id), font instanceof BundledFont ? font.object(this.doc.context) : object!);
    resources.set(PDFName.of('Font'), list);
    return this.form(content, widget, width, height, resources, kept?.matrix);
  }

  /** What the form has drawn besides the old answer: frame, background, cells. Undefined when they cannot be told apart. */
  private keep(widget: PageWidget, width: number, height: number): Kept | undefined {
    const stream = getStream(getDict(widget.dict, 'AP'), 'N');
    const bytes = streamBytes(stream);
    const box = getNumbers(stream?.dict, 'BBox', 4);
    if (!stream || !bytes || !box || [0, 0, width, height].some((v, i) => Math.abs(v - box[i]!) > SAME_SIZE)) return undefined;
    const parts: string[] = [];
    const painted = { inside: false, outside: false };
    let [from, inside, scopes] = [0, 0, 0];
    const reader = new ContentReader(bytes);
    for (let op = reader.next(); op; op = reader.next()) {
      if (PAINTS.has(op.op)) painted[inside > 0 ? 'inside' : 'outside'] = true;
      if (inside > 0) {
        if (op.op === 'BMC' || op.op === 'BDC') inside++;
        else if (op.op === 'EMC' && --inside === 0) from = op.end;
      } else if (op.op === 'BMC' && op.args[0] instanceof NameToken && op.args[0].name === 'Tx') {
        parts.push(rawText(bytes.subarray(from, op.start)));
        inside = 1;
      } else if (['Tj', 'TJ', "'", '"'].includes(op.op)) return undefined;
      else if (op.op === 'q') scopes++;
      else if (op.op === 'Q' && --scopes < 0) return undefined;
    }
    if (inside === 0) parts.push(rawText(bytes.subarray(from)));
    if (painted.inside && !painted.outside) return undefined;
    return { content: `${parts.join(' ').trim()}${' Q'.repeat(scopes)}`, resources: getDict(stream.dict, 'Resources'), matrix: getNumbers(stream.dict, 'Matrix', 6) };
  }

  /** Background and frame as the form describes them. */
  private frame(widget: PageWidget, width: number, height: number): string {
    const [background, color, edge] = [widget.color('BG'), widget.color('BC'), widget.border];
    const isRound = widget.kind === 'radio';
    const round = (radius: number): string => pathAround(CIRCLE, width / 2, height / 2, radius / 0.55);
    const out = background ? [`${paint(background)} ${isRound ? round(Math.min(width, height) / 2) : `0 0 ${num(width)} ${num(height)} re`} f`] : [];
    if (color && edge > 0) {
      const style = getDict(widget.dict, 'BS');
      const kind = getName(style, 'S');
      const dash = kind === 'D' ? `[${(getArray(style, 'D')?.asArray() ?? []).map(String).join(' ') || '3'}] 0 d` : '';
      const line = isRound ? `${round((Math.min(width, height) - edge) / 2)}s`
        : kind === 'U' ? `0 ${num(edge / 2)} m ${num(width)} ${num(edge / 2)} l S`
        : `${[edge / 2, edge / 2, width - edge, height - edge].map(num).join(' ')} re s`;
      const cells = widget.isComb ? Array.from({ length: widget.maxLength! - 1 }, (_, i) => num(((i + 1) * width) / widget.maxLength!)).map((x) => `${x} 0 m ${x} ${num(height)} l S`) : [];
      out.push([paint(color).toUpperCase(), `${num(edge)} w`, dash, line, ...cells].filter(Boolean).join(' '));
    }
    return out.length ? `q ${out.join('\n')} Q` : '';
  }

  /** A box for a form that has no drawing of it, with or without a mark. */
  private async box(widget: PageWidget, isOn: boolean): Promise<PDFRef> {
    const [width, height] = sizeOf(widget);
    const { colorOps } = await this.reader.style(widget);
    const { path, isLine } = MARKS[widget.mark] ?? MARKS[widget.kind === 'radio' ? 'l' : '4']!;
    const radius = Math.max(1, Math.min(width, height) / 2 - 2 * widget.border);
    const mark = `${pathAround(path, width / 2, height / 2, radius)}${isLine ? 'S' : 'h f'}`;
    const draw = isLine ? `${colorOps.toUpperCase()} ${num(0.24 * radius)} w 1 J 1 j ${mark}` : `${colorOps} ${mark}`;
    return this.form([this.frame(widget, width, height), ...(isOn ? [`q ${draw} Q`] : [])].join('\n'), widget, width, height);
  }

  private form(content: string, widget: PageWidget, width: number, height: number, resources?: PDFDict, matrix?: number[]): PDFRef {
    const { context } = this.doc;
    const turned = { 0: undefined, 90: [0, 1, -1, 0, height, 0], 180: [-1, 0, 0, -1, width, height], 270: [0, -1, 1, 0, 0, width] }[widget.turn];
    const Matrix = matrix ?? turned;
    const stream = context.flateStream(Uint8Array.from(content, (c) => c.charCodeAt(0)), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], ...(Matrix && { Matrix }) });
    if (resources) stream.dict.set(PDFName.of('Resources'), resources);
    return context.register(stream);
  }
}

/** Width and height of a field for someone who reads its text. */
function sizeOf({ box, turn }: PageWidget): [number, number] {
  const [width, height] = [box[2] - box[0], box[3] - box[1]];
  return turn % 180 === 0 ? [width, height] : [height, width];
}
