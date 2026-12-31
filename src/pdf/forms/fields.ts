/** Reads the form fields of a page: what can be filled in, where it is and what stands there. */
import { PDFBool, PDFDict, PDFHexString, PDFName, PDFStream, PDFString, type PDFArray, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { substituteFor } from '../text/bundled';
import { DEVICE_SPACES, toHex, type ColorSpace } from '../text/color';
import type { FontStore } from '../text/content';
import { ContentReader, NameToken } from '../text/lexer';
import type { PdfFont } from '../text/pdfFont';
import { asName, asNumber, getArray, getDict, getName, getNumber, getNumbers, getStream, lookup, name, streamBytes } from '../text/pdfObjects';
import type { FieldKind, FieldLook, FieldOption, FieldValue, FieldWidget, FormField } from './model';

/** /Ff: what kind of field it is and how it behaves. */
const FLAG = { readOnly: 1, required: 1 << 1, multiline: 1 << 12, password: 1 << 13, sticky: 1 << 14, radio: 1 << 15, push: 1 << 16, combo: 1 << 17, editable: 1 << 18, file: 1 << 20, multiple: 1 << 21, comb: 1 << 24 };
/** /F of annotations that are not shown. */
const UNSEEN = 2 | 32;
/** Smaller fields cannot be used. */
const SMALLEST = 1;

/** The names forms use for the fonts that every viewer has. */
const SHORT_NAMES: Readonly<Record<string, string>> = {
  Helv: 'Helvetica', HeBo: 'Helvetica-Bold', HeOb: 'Helvetica-Oblique', HeBO: 'Helvetica-BoldOblique',
  TiRo: 'Times-Roman', TiBo: 'Times-Bold', TiIt: 'Times-Italic', TiBI: 'Times-BoldItalic',
  Cour: 'Courier', CoBo: 'Courier-Bold', CoOb: 'Courier-Oblique', CoBO: 'Courier-BoldOblique',
  ZaDb: 'ZapfDingbats', Symb: 'Symbol',
};

/** What a text string, a name or a stream says. */
export function textOf(object: PDFObject | undefined): string | undefined {
  const written = object instanceof PDFStream ? PDFHexString.fromBytes(streamBytes(object) ?? new Uint8Array()) : object;
  if (written instanceof PDFName) return written.decodeText();
  if (!(written instanceof PDFString || written instanceof PDFHexString)) return undefined;
  const bytes = written.asBytes();
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? new TextDecoder().decode(bytes) : written.decodeText();
}

const listOf = (array: PDFArray | undefined): (PDFObject | undefined)[] => Array.from({ length: array?.size() ?? 0 }, (_, i) => array!.lookup(i));
const dictsOf = (array: PDFArray | undefined): PDFDict[] => listOf(array).filter((item) => item instanceof PDFDict);

/** Whether the form asks viewers to draw all answers, whatever it has drawn itself. */
export const isRedrawn = (doc: PDFDocument): boolean => lookup(getDict(doc.catalog, 'AcroForm'), 'NeedAppearances') === PDFBool.True;

/** A widget or field and what it belongs to, nearest first. */
export function lineOf(dict: PDFDict): PDFDict[] {
  const line: PDFDict[] = [];
  for (let at: PDFDict | undefined = dict; at && !line.includes(at); at = getDict(at, 'Parent')) line.push(at);
  return line;
}

/** What a field does not say itself comes from the fields it belongs to. */
export const inherited = (line: readonly PDFDict[], key: string): PDFObject | undefined => line.map((at) => lookup(at, key)).find((value) => value !== undefined);

/** A place on a page where the answer to a field is shown, as it is in the document. */
export class PageWidget {
  /** What holds the answer: the widget itself, unless several of them show the same field. */
  readonly owner: PDFDict;
  /** Parts of the field that say nothing about it by themselves. */
  readonly below: readonly PDFDict[];
  readonly name: string;
  readonly kind: FieldKind;
  readonly flags: number;
  readonly box: FieldWidget['box'];

  private constructor(
    readonly dict: PDFDict,
    /** The widget and what it belongs to, nearest first. */
    private readonly line: readonly PDFDict[],
    kind: FieldKind,
    box: FieldWidget['box'],
    nameless: string,
  ) {
    const names = line.map((at) => textOf(lookup(at, 'T')));
    this.owner = line[names.findIndex(Boolean)] ?? dict;
    this.below = line.slice(0, line.indexOf(this.owner));
    this.name = names.filter(Boolean).reverse().join('.') || nameless;
    this.kind = kind;
    this.flags = asNumber(this.get('Ff')) ?? 0;
    this.box = box;
  }

  /** Reads an annotation, if it is something that can be filled in. `nameless` tells it apart from others without a name. */
  static read(annotation: PDFObject | undefined, nameless: string): PageWidget | undefined {
    if (!(annotation instanceof PDFDict) || getName(annotation, 'Subtype') !== 'Widget' || (getNumber(annotation, 'F') ?? 0) & UNSEEN) return undefined;
    const rect = getNumbers(annotation, 'Rect', 4);
    if (!rect) return undefined;
    const [x0, y0, x1, y1] = rect as [number, number, number, number];
    const box: FieldWidget['box'] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    if (box[2] - box[0] < SMALLEST || box[3] - box[1] < SMALLEST) return undefined;
    const line = lineOf(annotation);
    const flags = asNumber(inherited(line, 'Ff')) ?? 0;
    const type = asName(inherited(line, 'FT'));
    const kind = type === 'Tx' ? 'text' : type === 'Ch' ? 'choice' : type !== 'Btn' || flags & FLAG.push ? undefined : flags & FLAG.radio ? 'radio' : 'check';
    return kind && new PageWidget(annotation, line, kind, box, nameless);
  }

  get(key: string): PDFObject | undefined {
    return inherited(this.line, key);
  }

  has(flag: keyof typeof FLAG): boolean {
    return (this.flags & FLAG[flag]) !== 0;
  }

  get isBox(): boolean {
    return this.kind === 'check' || this.kind === 'radio';
  }

  /** The names of the drawings of a box, as they are written in the document. */
  get states(): PDFName[] {
    const drawings = getDict(this.dict, 'AP');
    return ['N', 'D'].flatMap((key) => getDict(drawings, key)?.keys() ?? []).filter((state) => state.decodeText() !== 'Off');
  }

  /** The answer that a box stands for. */
  get state(): string {
    const own = this.states[0]?.decodeText() ?? getName(this.dict, 'AS');
    if (own !== undefined && own !== 'Off') return own;
    return this.kind === 'check' ? 'Yes' : String(Math.max(0, dictsOf(getArray(this.owner, 'Kids')).indexOf(this.dict)) + 1);
  }

  /** The letter that stands for the mark in a box. */
  get mark(): string {
    return textOf(lookup(getDict(this.dict, 'MK'), 'CA')) ?? '';
  }

  get options(): FieldOption[] {
    return listOf(getArrayOf(this.get('Opt'))).flatMap((option) => {
      const [value, label] = isArray(option) ? [textOf(option.lookup(0)), textOf(option.lookup(1))] : [textOf(option), undefined];
      return value === undefined ? [] : [{ value, label: label ?? value }];
    });
  }

  get value(): FieldValue {
    const value = this.get('V');
    if (this.isBox) {
      // What is seen counts, not what the form believes.
      const kids = dictsOf(getArray(this.owner, 'Kids'));
      const shown = (kids.length ? kids : [this.dict]).flatMap((kid) => getName(kid, 'AS') ?? []);
      const state = shown.length ? shown.find((other) => other !== 'Off') : textOf(value);
      return state && state !== 'Off' ? [state] : [];
    }
    if (this.kind === 'text') return [(textOf(value) ?? '').replace(/\r\n?/g, '\n')].filter(Boolean);
    const { options } = this;
    const chosen = value === undefined ? listOf(getArrayOf(this.get('I'))).map((i) => options[asNumber(i) ?? -1]?.value) : (isArray(value) ? listOf(value) : [value]).map(textOf);
    // Some forms store what people read instead.
    return chosen.flatMap((text) => (text ? [options.some((option) => option.value === text) ? text : (options.find((option) => option.label === text)?.value ?? text)] : []));
  }

  get maxLength(): number | undefined {
    const length = asNumber(this.get('MaxLen'));
    return this.kind === 'text' && length && length > 0 ? length : undefined;
  }

  get isComb(): boolean {
    return this.maxLength !== undefined && this.has('comb') && !this.has('multiline') && !this.has('password') && !this.has('file');
  }

  get turn(): FieldWidget['turn'] {
    const turn = getNumber(getDict(this.dict, 'MK'), 'R') ?? 0;
    return turn % 90 === 0 ? ((((turn % 360) + 360) % 360) as FieldWidget['turn']) : 0;
  }

  /** Width of the frame, which is 1 unless the form says something else. */
  get border(): number {
    const width = getNumber(getDict(this.dict, 'BS'), 'W') ?? asNumber(getArray(this.dict, 'Border')?.lookup(2));
    return Math.max(0, width ?? 1);
  }

  /** A colour of the frame or of what is inside, as components. */
  color(key: 'BG' | 'BC'): number[] | undefined {
    const components = listOf(getArray(getDict(this.dict, 'MK'), key)).map((value) => asNumber(value) ?? 0);
    return spaceOf(components) && components;
  }
}

const isArray = (object: PDFObject | undefined): object is PDFArray => object !== undefined && 'asArray' in object;
const getArrayOf = (object: PDFObject | undefined): PDFArray | undefined => (isArray(object) ? object : undefined);

/** The colour space that a list of components is meant for. */
function spaceOf(components: readonly number[]): ColorSpace | undefined {
  return components.length === 1 ? DEVICE_SPACES.gray : components.length === 3 ? DEVICE_SPACES.rgb : components.length === 4 ? DEVICE_SPACES.cmyk : undefined;
}

/** All fields on a page that can be filled in. */
export function pageWidgets(doc: PDFDocument, page: number): PageWidget[] {
  const annotations = getArray(doc.getPage(page).node, 'Annots');
  return listOf(annotations).flatMap((annotation, i) => PageWidget.read(annotation, `#${page}/${i}`) ?? []);
}

/** How the answer to a field is written. */
export interface AnswerStyle {
  font: PdfFont;
  /** The name of the font in the form, and the font itself if the form has it and answers can be written with it. */
  key: string;
  object: PDFObject | undefined;
  /** In points. 0: as large as fits. */
  size: number;
  /** Operators that set the colour. */
  colorOps: string;
  color: string;
}

export class FormReader {
  private readonly acroForm: PDFDict | undefined;
  readonly isRedrawn: boolean;
  private pagesByName: Map<string, number[]> | undefined;

  constructor(
    private readonly doc: PDFDocument,
    private readonly fonts: FontStore,
  ) {
    this.acroForm = getDict(doc.catalog, 'AcroForm');
    this.isRedrawn = isRedrawn(doc);
  }

  /** Whether the form leaves it to viewers to draw the answer. */
  isLeftToViewers(widget: PageWidget): boolean {
    const { value, isBox, state } = widget;
    if (value.length === 0 || (isBox && value[0] !== state)) return false;
    const drawings = getDict(widget.dict, 'AP');
    return isBox ? !getStream(getDict(drawings, 'N'), state) : this.isRedrawn || !getStream(drawings, 'N');
  }

  async page(index: number): Promise<FieldWidget[]> {
    const out: FieldWidget[] = [];
    for (const widget of pageWidgets(this.doc, index)) out.push(await this.describe(widget));
    return out;
  }

  async describe(widget: PageWidget): Promise<FieldWidget> {
    const { box, turn } = widget;
    const isUndrawn = !this.isRedrawn && this.isLeftToViewers(widget);
    return { field: this.field(widget), box, turn, ...(widget.isBox && { state: widget.state }), look: await this.look(widget), ...(isUndrawn && { isUndrawn }) };
  }

  private field(widget: PageWidget): FormField {
    const { kind, value, maxLength, isComb } = widget;
    const actions = widget.get('AA');
    const isCalculated = actions instanceof PDFDict && lookup(actions, 'C') !== undefined;
    const field: FormField = {
      name: widget.name,
      label: textOf(widget.get('TU'))?.trim() || widget.name.slice(widget.name.lastIndexOf('.') + 1),
      // Nothing is calculated here, so someone has to be able to do it.
      kind, value, pages: this.pagesOf(widget.name), isReadOnly: widget.has('readOnly') && !isCalculated, isRequired: widget.has('required'), ...(isCalculated && { isCalculated }),
    };
    if (kind === 'text') Object.assign(field, { ...(widget.has('multiline') && { isMultiline: true }), ...(widget.has('password') && { isPassword: true }), ...(maxLength && { maxLength }), ...(isComb && { isComb }) });
    else if (kind === 'choice') {
      const isList = !widget.has('combo');
      Object.assign(field, { options: widget.options, ...(isList && { isList }), ...(isList && widget.has('multiple') && { isMultiple: true }), ...(!isList && widget.has('editable') && { isEditable: true }) });
    } else if (widget.has('sticky')) field.isSticky = true;
    return field;
  }

  private pagesOf(field: string): number[] {
    if (!this.pagesByName) {
      this.pagesByName = new Map();
      for (let page = 0; page < this.doc.getPageCount(); page++) {
        for (const widget of pageWidgets(this.doc, page)) {
          const pages = this.pagesByName.get(widget.name) ?? [];
          if (pages.at(-1) !== page) this.pagesByName.set(widget.name, [...pages, page]);
        }
      }
    }
    return this.pagesByName.get(field) ?? [];
  }

  private async look(widget: PageWidget): Promise<FieldLook> {
    const { font, object, size, color } = await this.style(widget);
    const align = asNumber(widget.get('Q') ?? lookup(this.acroForm, 'Q'));
    const background = widget.color('BG');
    return {
      font: substituteFor(font).id, ...(object && { own: font.key }), size, color,
      align: align === 1 ? 'center' : align === 2 ? 'right' : 'left',
      ...(background && { background: toHex(spaceOf(background)!.rgb(background)) }),
      border: widget.border,
    };
  }

  /** Reads what a field says about its text (/DA). */
  async style(widget: PageWidget): Promise<AnswerStyle> {
    const written = widget.get('DA') ?? lookup(this.acroForm, 'DA');
    let [fontName, size, colorOps, color] = ['Helv', 0, '0 g', '#000000'];
    const reader = new ContentReader(written instanceof PDFString || written instanceof PDFHexString ? written.asBytes() : new Uint8Array());
    for (let op = reader.next(); op; op = reader.next()) {
      const [first, second] = op.args;
      if (op.op === 'Tf' && first instanceof NameToken && typeof second === 'number') [fontName, size] = [first.name, Math.abs(second)];
      const components = op.args.filter((arg) => typeof arg === 'number');
      const space = ['g', 'rg', 'k'].includes(op.op) ? spaceOf(components) : undefined;
      if (space) [colorOps, color] = [`${components.join(' ')} ${op.op}`, toHex(space.rgb(components))];
    }
    return { ...(await this.font(fontName, widget)), key: fontName, size, colorOps, color };
  }

  private async font(key: string, widget: PageWidget): Promise<Pick<AnswerStyle, 'font' | 'object'>> {
    for (const resources of [getDict(this.acroForm, 'DR'), getDict(getDict(getDict(widget.dict, 'AP'), 'N'), 'Resources')]) {
      const fonts = getDict(resources, 'Font');
      const dict = getDict(fonts, key);
      const object = fonts?.get(name(key));
      if (!dict || !object) continue;
      const font = await this.fonts.get(object, dict);
      return { font, object: font.kind === 'type3' || font.vertical ? undefined : object };
    }
    // The name still says what it should look like.
    const known = this.doc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: SHORT_NAMES[key] ?? key, Encoding: 'WinAnsiEncoding' });
    return { font: await this.fonts.get(undefined, known), object: undefined };
  }
}
