/**
 * Writes changed drawing instructions back into a document. Every operator that
 * did not change is copied byte for byte, and whatever pages share (forms,
 * resources) is copied before it is changed, so that no other page is affected.
 */
import { PDFDict, PDFName, type PDFContext, type PDFObject, type PDFRawStream, type PDFRef, type PDFStream } from '@cantoo/pdf-lib';
import type { Box } from '../engines/geometry';
import type { ContentUnit, Paint } from './content';
import { ContentReader, DictToken, NameToken, StringToken, type Operand } from './lexer';
import { getDict, name } from './pdfObjects';

/** A number the way PDF wants it: no exponent, and only as many digits as matter. */
export function num(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 1e-9) return '0';
  const digits = Math.min(10, Math.max(0, 8 - Math.ceil(Math.log10(Math.abs(value)))));
  const text = value.toFixed(digits);
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

const hex = (bytes: Iterable<number>): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

/** Character codes as a string operand. */
export function stringOperand(codes: readonly { code: number; length: number }[], isSimple: boolean): string {
  if (!isSimple) return `<${hex(codes.flatMap(({ code, length }) => Array.from({ length }, (_, i) => Math.floor(code / 256 ** (length - 1 - i)) & 0xff)))}>`;
  return `(${codes.map(({ code }) => (code === 0x28 || code === 0x29 || code === 0x5c ? `\\${String.fromCharCode(code)}` : code === 0x0d ? '\\r' : code === 0x0a ? '\\n' : String.fromCharCode(code))).join('')})`;
}

/** Text for reading, as UTF-16. */
export const textString = (text: string): string => `<FEFF${Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase()}>`;

export function operandText(operand: Operand): string {
  if (typeof operand === 'number') return num(operand);
  if (operand instanceof NameToken) return String(name(operand.name));
  if (operand instanceof StringToken) return `<${hex(operand.bytes)}>`;
  if (operand instanceof DictToken) return `<<${[...operand.entries].map(([key, value]) => `${String(name(key))} ${operandText(value)}`).join(' ')}>>`;
  return Array.isArray(operand) ? `[${operand.map(operandText).join(' ')}]` : String(operand);
}

const toBytes = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

export class UnitWriter {
  private readonly splices: { start: number; end: number; bytes: Uint8Array; order: number }[] = [];
  private resources: PDFDict | undefined;
  private readonly categories = new Map<string, PDFDict>();
  /** Resources that new instructions use, such as `XObject/Im1`. */
  readonly named = new Set<string>();

  constructor(
    readonly unit: ContentUnit,
    private readonly context: PDFContext,
  ) {}

  get isChanged(): boolean {
    return this.splices.length > 0;
  }

  /** The unit's resources if something was added to them. */
  get changedResources(): PDFDict | undefined {
    return this.resources;
  }

  /** Strings and arrays need no space around them, so the instructions next to this one may touch it. */
  replace({ start, end }: { start: number; end: number }, text: string): void {
    const isApart = (byte: number | undefined): boolean => byte === undefined || byte <= 0x20;
    const { bytes } = this.unit;
    const apart = `${isApart(bytes[start - 1]) ? '' : ' '}${text}${isApart(bytes[end]) ? '' : ' '}`;
    this.splices.push({ start, end, bytes: toBytes(apart), order: this.splices.length });
  }

  insert(at: number, text: string): void {
    this.splices.push({ start: at, end: at, bytes: toBytes(`\n${text}\n`), order: this.splices.length });
  }

  /** The name of a resource in this unit, with its slash. Adds the resource when the unit does not have it. */
  nameFor(category: string, object: PDFObject, prefix: string): string {
    const existing = this.categories.get(category) ?? getDict(this.unit.resources, category);
    for (const [key, value] of existing?.entries() ?? []) {
      if (value !== object) continue;
      this.named.add(`${category}/${key.decodeText()}`);
      return String(key);
    }
    const entries = this.ownEntries(category);
    let i = 1;
    while (entries.has(name(`${prefix}${i}`))) i++;
    entries.set(name(`${prefix}${i}`), object);
    return `/${prefix}${i}`;
  }

  /** Forgets a resource that nothing uses any more, so that it does not stay in the file. */
  forget(category: string, key: string): void {
    this.ownEntries(category).delete(name(key));
  }

  /** The unit's own copy of a part of its resources. */
  private ownEntries(category: string): PDFDict {
    let entries = this.categories.get(category);
    if (!entries) {
      this.resources ??= this.unit.resources?.clone(this.context) ?? PDFDict.withContext(this.context);
      entries = getDict(this.unit.resources, category)?.clone(this.context) ?? PDFDict.withContext(this.context);
      this.resources.set(name(category), entries);
      this.categories.set(category, entries);
    }
    return entries;
  }

  /** Operators that select a colour in this unit, for filling or for outlines. */
  paintOps(paint: Paint, use: 'fill' | 'stroke', from: 'fill' | 'stroke' = use): string {
    const isForeign = paint.unit !== undefined && paint.unit !== this.unit && paint.unit.resources !== this.unit.resources;
    if (!isForeign && use === from) return paint.ops;
    const resource = (category: string, prefix: string, key: string): string => {
      const object = isForeign ? getDict(paint.unit!.resources, category)?.get(name(key)) : undefined;
      return object ? this.nameFor(category, object, prefix) : String(name(key));
    };
    const out: string[] = [];
    const reader = new ContentReader(toBytes(paint.ops));
    for (let op = reader.next(); op; op = reader.next()) {
      const isSpace = op.op.toLowerCase() === 'cs';
      const args = op.args.map((arg) => {
        if (!(arg instanceof NameToken)) return operandText(arg);
        if (!isSpace) return resource('Pattern', 'UP', arg.name);
        return /^(Device(Gray|RGB|CMYK)|Pattern)$/.test(arg.name) ? String(name(arg.name)) : resource('ColorSpace', 'UC', arg.name);
      });
      const operator = use === from ? op.op : use === 'stroke' ? op.op.toUpperCase() : op.op.toLowerCase();
      out.push([...args, operator].join(' '));
    }
    return out.join(' ');
  }

  bytes(prefix = '', suffix = ''): Uint8Array {
    const { bytes } = this.unit;
    // At the same place, what is inserted comes before the operator that starts there.
    const splices = [...this.splices].sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order);
    const parts: Uint8Array[] = [toBytes(prefix)];
    let at = 0;
    for (const splice of splices) {
      if (splice.start < at) continue;
      parts.push(bytes.subarray(at, splice.start), splice.bytes);
      at = splice.end;
    }
    parts.push(bytes.subarray(at), toBytes(suffix));
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

/** Entries that describe how the old data was stored, or keep a private copy of it. */
const STREAM_ENTRIES = new Set(['Length', 'Filter', 'DecodeParms', 'DL', 'F', 'FFilter', 'FDecodeParms', 'PieceInfo', 'LastModified'].map((key) => PDFName.of(key)));

/** What a drawing consists of from now on, as far as it changed. */
export interface FormChange {
  bytes: Uint8Array;
  resources?: PDFDict | undefined;
  /** Nothing can be seen outside of this. */
  box?: Box | undefined;
}

/** A changed copy of a drawing. */
export function copyForm(stream: PDFStream, { bytes, resources, box }: FormChange, context: PDFContext): PDFRef {
  const copy: PDFRawStream = context.flateStream(bytes);
  for (const [key, value] of stream.dict.entries()) if (!STREAM_ENTRIES.has(key)) copy.dict.set(key, value);
  if (resources) copy.dict.set(name('Resources'), resources);
  if (box) copy.dict.set(name('BBox'), context.obj(box.map((v) => Number(v.toFixed(5)))));
  return context.register(copy);
}
