/**
 * Fields travel with their pages. A copied page brings its widgets, but the
 * fields they belong to, and the fonts and settings these rely on, are in the
 * form of the document: one tree for all of its pages. Here the part of that
 * tree that belongs to copied pages is built again and added to the form of
 * the new document. Answers on other pages stay behind.
 */
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFObject, type PDFPage } from '@cantoo/pdf-lib';
import { inherited, isRedrawn, lineOf, textOf } from '../forms/fields';
import { ContentReader, NameToken } from '../text/lexer';
import { asName, asNumber, getArray, getDict, getName, lookup, name, rawText } from '../text/pdfObjects';
import { num } from '../text/units';
import { keepOptions } from './prune';

/** Parts of the form travel in the first page, so that fonts they share with the pages are copied once. */
const LUGGAGE = 'UniquePdfForm';
/** What fields say about themselves and about the fields below them. */
const OWN = ['FT', 'T', 'TU', 'TM', 'Ff', 'V', 'DV', 'DA', 'Q', 'DS', 'RV', 'Opt', 'TI', 'I', 'MaxLen'];
/** A signature is about the document that was signed. */
const SIGNED = ['V', 'DV', 'SV', 'Lock'];
const READ_ONLY = 1;
/** Every viewer has functions that check and format dates, numbers and the like. Other scripts can be about other fields. */
const ENTRY_ACTIONS = ['K', 'F', 'V'];
const BUILT_IN_CALL = /^\s*AF[A-Z]\w*\s*\([^()]*\)\s*;?\s*$/;

const isSignature = (line: readonly PDFDict[]): boolean => asName(inherited(line, 'FT')) === 'Sig';
const isCalculated = (line: readonly PDFDict[]): boolean => line.some((at) => lookup(getDict(at, 'AA'), 'C') !== undefined);

/** What a field does when something is typed, as far as it makes sense in another document. */
function carriedActions(field: PDFDict): PDFDict | undefined {
  const actions = getDict(field, 'AA');
  const carried = PDFDict.withContext(field.context);
  for (const key of ENTRY_ACTIONS) {
    const action = getDict(actions, key);
    if (!BUILT_IN_CALL.test(textOf(lookup(action, 'JS')) ?? '')) continue;
    const call = PDFDict.withContext(field.context);
    for (const part of ['S', 'JS']) call.set(name(part), lookup(action, part)!);
    carried.set(name(key), call);
  }
  return carried.keys().length ? carried : undefined;
}

/** What changes in a widget that is copied into another document. */
export function carriedWidget(widget: PDFDict): Record<string, PDFObject | undefined> {
  if (getName(widget, 'Subtype') !== 'Widget') return {};
  return { Parent: undefined, AA: carriedActions(widget), ...(isSignature(lineOf(widget)) && Object.fromEntries(SIGNED.map((key) => [key, undefined]))) };
}

/** What is in a list, with something only where it is a dictionary. */
const entriesOf = (list: PDFArray | undefined): (PDFDict | undefined)[] =>
  Array.from({ length: list?.size() ?? 0 }, (_, i) => list!.lookup(i)).map((entry) => (entry instanceof PDFDict ? entry : undefined));
const dictsIn = (list: PDFArray | undefined): PDFDict[] => entriesOf(list).filter((entry) => entry !== undefined);

/** The annotations of a page, with something only where they belong to a form. */
const widgetsOn = (page: PDFDict): (PDFDict | undefined)[] => entriesOf(getArray(page, 'Annots')).map((annotation) => (getName(annotation, 'Subtype') === 'Widget' ? annotation : undefined));

/** The operators that say how text is written. */
function appearance(written: PDFObject | undefined): { bytes: Uint8Array; fonts: { name: string; size: number; start: number; end: number }[] } {
  const bytes = written instanceof PDFString || written instanceof PDFHexString ? written.asBytes() : new Uint8Array();
  const fonts = [];
  const reader = new ContentReader(bytes);
  for (let op = reader.next(); op; op = reader.next()) {
    const [font, size] = op.args;
    if (op.op === 'Tf' && font instanceof NameToken && typeof size === 'number') fonts.push({ name: font.name, size, start: op.start, end: op.end });
  }
  return { bytes, fonts };
}

function renameFonts(written: PDFObject, renamed: ReadonlyMap<string, string>): PDFObject {
  const { bytes, fonts } = appearance(written);
  let [text, from] = ['', 0];
  for (const font of fonts) {
    const other = renamed.get(font.name);
    if (!other) continue;
    text += `${rawText(bytes.subarray(from, font.start))}${String(name(other))} ${num(font.size)} Tf`;
    from = font.end;
  }
  return from ? PDFHexString.fromBytes(Uint8Array.from(text + rawText(bytes.subarray(from)), (c) => c.charCodeAt(0))) : written;
}

/** Fonts that every viewer has are the same everywhere. Embedded ones may have different letters. */
function isSameFont(a: PDFDict, b: PDFDict): boolean {
  const isEmbedded = (font: PDFDict): boolean => font.has(name('FontDescriptor')) || !['Type1', 'TrueType'].includes(getName(font, 'Subtype') ?? '');
  const look = (font: PDFDict): string => ['BaseFont', 'Encoding'].map((key) => String(lookup(font, key))).join();
  return a === b || (!isEmbedded(a) && !isEmbedded(b) && look(a) === look(b));
}

/** A name that nothing has yet. */
function freeName(wanted: string, isTaken: (other: string) => boolean): string {
  let free = wanted;
  for (let i = 2; isTaken(free); i++) free = `${wanted}_${i}`;
  return free;
}

export const hasFields = (page: PDFPage): boolean => widgetsOn(page.node).some(Boolean);

/** Names of the outermost fields that a document has when only some of its pages stay. */
export function fieldNames(doc: PDFDocument, pages: readonly PDFPage[]): Set<string> {
  const names = new Set<string>();
  const add = (name: string | undefined): void => void (name && names.add(name));
  const kept = new Set(pages.flatMap((page) => widgetsOn(page.node)));
  const gone = new Set(doc.getPages().flatMap((page) => widgetsOn(page.node)).filter((widget) => !kept.has(widget)));
  const seen = new Set<PDFDict>();
  const walk = (fields: PDFArray | undefined, above?: string): void => {
    for (const field of dictsIn(fields)) {
      if (seen.has(field)) continue;
      seen.add(field);
      const [own, kids] = [above ?? textOf(lookup(field, 'T')), getArray(field, 'Kids')];
      if (kids?.size()) walk(kids, own);
      else if (!gone.has(field)) add(own);
    }
  };
  walk(getArray(getDict(doc.catalog, 'AcroForm'), 'Fields'));
  // Not every form lists all of its fields.
  for (const widget of kept) if (widget) add(lineOf(widget).map((at) => textOf(lookup(at, 'T'))).findLast(Boolean));
  return names;
}

export class CarriedForm {
  /** The widget of the source that a copied one was made from. */
  private readonly origins = new Map<PDFDict, PDFDict>();
  /** What fields are made from in the new document, by the field in the source. */
  private readonly parts = new Map<PDFDict, PDFDict>();
  /** How the form writes answers when a field does not say it. */
  private defaultStyle: PDFObject | undefined;

  /**
   * `source` and `target` are the same document when its own pages are used again.
   * `names` are those that the fields of the target have. New ones are added.
   */
  constructor(
    private readonly source: PDFDocument,
    private readonly target: PDFDocument,
    private readonly names: Set<string>,
  ) {}

  /** Prepares pages for being copied, all of them at once. Afterwards, `restore` has to be called, then `unpack` with the copies. */
  pack(pages: readonly number[]): { restore: () => void; unpack: (copies: readonly PDFPage[]) => void } {
    const { context, catalog } = this.source;
    const widgets = pages.map((page) => widgetsOn(this.source.getPage(page).node));
    const lines = widgets.flat().flatMap((widget) => (widget ? [lineOf(widget)] : []));
    const fields = [...new Set(lines.flatMap((line) => line.slice(1)))];
    const form = getDict(catalog, 'AcroForm');
    const fonts = getDict(getDict(form, 'DR'), 'Font');
    const needed = PDFDict.withContext(context);
    for (const line of lines) {
      for (const font of appearance(inherited(line, 'DA') ?? lookup(form, 'DA')).fonts) {
        const object = fonts?.get(name(font.name));
        if (object) needed.set(name(font.name), object);
      }
    }
    const luggage = PDFDict.withContext(context);
    luggage.set(name('Fields'), context.obj(fields.map((field) => this.part(field))));
    luggage.set(name('Font'), needed);
    const { node } = this.source.getPage(pages[0]!);
    if (lines.length) node.set(name(LUGGAGE), luggage);
    return {
      restore: () => void node.delete(name(LUGGAGE)),
      unpack: (copies) => {
        const copied = getDict(copies[0]!.node, LUGGAGE);
        if (!copied) return;
        copies[0]!.node.delete(name(LUGGAGE));
        copies.forEach((copy, i) => widgetsOn(copy.node).forEach((widget, k) => widget && this.origins.set(widget, widgets[i]![k]!)));
        fields.forEach((field, i) => this.parts.set(field, getArray(copied, 'Fields')!.lookup(i, PDFDict)));
        this.defaultStyle = lookup(form, 'DA');
        this.addFonts(getDict(copied, 'Font')!);
      },
    };
  }

  /** The widgets of a page that is used again are copies of those in `copies`. */
  repeat(copies: ReadonlyMap<PDFDict, PDFDict>): void {
    for (const [widget, copy] of copies) if (getName(widget, 'Subtype') === 'Widget') this.origins.set(copy, this.origins.get(widget) ?? widget);
  }

  /** Makes fields of the widgets on copied pages. Widgets that show the same field do so again, but nothing else does. */
  addFields(pages: readonly PDFPage[]): void {
    const { context } = this.target;
    const made = new Map<PDFDict, { ref: PDFRef; dict: PDFDict; kids: Map<PDFDict, PDFRef> }>();
    const roots = new Set<PDFRef>();
    const named = new Map<PDFDict, string>();
    const done = new Set<PDFDict>();
    for (const page of pages) {
      for (const [i, widget] of widgetsOn(page.node).entries()) {
        const origin = widget && this.origins.get(widget);
        if (!origin || done.has(widget)) continue;
        done.add(widget);
        const line = lineOf(origin);
        widget.delete(name('Parent'));
        if (inherited(line, 'FT') === undefined) continue;
        const list = getArray(page.node, 'Annots')!;
        const entry = list.get(i);
        const ref = entry instanceof PDFRef ? entry : context.register(widget);
        if (ref !== entry) list.set(i, ref);

        const copies = [widget];
        let [below, belowRef] = [origin, ref];
        for (const field of line.slice(1)) {
          let copy = made.get(field);
          if (!copy) {
            const dict = this.part(field).clone(context);
            copy = { dict, ref: context.register(dict), kids: new Map() };
            made.set(field, copy);
          }
          copies.at(-1)!.set(name('Parent'), copy.ref);
          copy.kids.set(below, belowRef);
          copies.push(copy.dict);
          [below, belowRef] = [field, copy.ref];
        }
        roots.add(belowRef);
        this.settle(line, copies);
        const outermost = line.findLastIndex((at) => textOf(lookup(at, 'T')));
        if (outermost >= 0) named.set(copies[outermost]!, textOf(lookup(line[outermost], 'T'))!);
      }
    }
    if (roots.size === 0) return;

    for (const [field, { dict, kids }] of made) {
      const order = entriesOf(getArray(field, 'Kids'));
      const positions = new Map(order.map((kid, i) => [kid, i]));
      const position = ([kid]: [PDFDict, PDFRef]): number => positions.get(kid) ?? order.length;
      dict.set(name('Kids'), context.obj([...kids].sort((a, b) => position(a) - position(b)).map(([, ref]) => ref)));
      keepOptions(dict, order.map((kid) => kid !== undefined && kids.has(kid)));
    }

    const form = this.form();
    const fields = getArray(form, 'Fields') ?? context.obj([]);
    form.set(name('Fields'), fields);
    this.tellApart(named);
    for (const ref of roots) fields.push(ref);
    // A second version of the form, which knows nothing about these fields.
    form.delete(name('XFA'));
    if (isRedrawn(this.source)) form.set(name('NeedAppearances'), PDFBool.True);
  }

  /** What a field takes along. */
  private part(field: PDFDict): PDFDict {
    const existing = this.parts.get(field);
    if (existing) return existing;
    const part = PDFDict.withContext(this.source.context);
    const isSigned = isSignature(lineOf(field));
    for (const key of OWN) {
      const value = field.get(name(key));
      if (value && !(isSigned && SIGNED.includes(key))) part.set(name(key), value);
    }
    const actions = carriedActions(field);
    if (actions) part.set(name('AA'), actions);
    return part;
  }

  /** Lets a field work without the form it comes from. `copies` are the copies of `line`. */
  private settle(line: readonly PDFDict[], copies: readonly PDFDict[]): void {
    const [widget, root] = [copies[0]!, copies.at(-1)!];
    if (this.source !== this.target) {
      const align = (doc: PDFDocument): number => asNumber(lookup(getDict(doc.catalog, 'AcroForm'), 'Q')) ?? 0;
      if (inherited(copies, 'DA') === undefined && this.defaultStyle) root.set(name('DA'), this.defaultStyle);
      if (inherited(copies, 'Q') === undefined && align(this.source) !== align(this.target)) root.set(name('Q'), PDFNumber.of(align(this.source)));
    }
    if (isSignature(line)) for (const key of SIGNED) widget.delete(name(key));
    if (!isCalculated(line)) return;
    // Nothing calculates it any more, so someone has to be able to do it.
    const actions = getDict(widget, 'AA')?.clone(widget.context);
    actions?.delete(name('C'));
    if (actions) widget.set(name('AA'), actions);
    const owner = Math.max(0, line.findIndex((at) => textOf(lookup(at, 'T'))));
    const flags = asNumber(inherited(line, 'Ff')) ?? 0;
    for (const below of copies.slice(0, owner)) below.delete(name('Ff'));
    copies[owner]!.set(name('Ff'), PDFNumber.of(flags & ~READ_ONLY));
  }

  /** Fields with the same name are the same field, so other forms cannot have it as well. */
  private tellApart(named: ReadonlyMap<PDFDict, string>): void {
    const own = new Set(named.values());
    const free = new Map<string, string>();
    for (const old of own) {
      free.set(old, this.names.has(old) ? freeName(old, (other) => this.names.has(other) || own.has(other)) : old);
      this.names.add(free.get(old)!);
    }
    for (const [field, old] of named) if (free.get(old) !== old) field.set(name('T'), PDFHexString.fromText(free.get(old)!));
  }

  private form(): PDFDict {
    const { catalog, context } = this.target;
    const existing = getDict(catalog, 'AcroForm');
    if (existing) return existing;
    const form = PDFDict.withContext(context);
    catalog.set(name('AcroForm'), context.register(form));
    return form;
  }

  /** Adds fonts of the source to those of the form. Fields use another name for a font when theirs is taken. */
  private addFonts(added: PDFDict): void {
    const { context } = this.target;
    const renamed = new Map<string, string>();
    const dictIn = (dict: PDFDict, key: string): PDFDict => {
      if (!getDict(dict, key)) dict.set(name(key), PDFDict.withContext(context));
      return getDict(dict, key)!;
    };
    for (const [key, font] of added.entries()) {
      const fonts = dictIn(dictIn(this.form(), 'DR'), 'Font');
      const wanted = key.decodeText();
      const [mine, dict] = [getDict(fonts, wanted), getDict(added, wanted)];
      if (mine && dict && isSameFont(mine, dict)) continue;
      const free = freeName(wanted, (other) => fonts.has(name(other)));
      if (free !== wanted) renamed.set(wanted, free);
      fonts.set(name(free), font);
    }
    if (renamed.size === 0) return;
    for (const dict of [...this.parts.values(), ...this.origins.keys()]) {
      const written = lookup(dict, 'DA');
      if (written) dict.set(name('DA'), renameFonts(written, renamed));
    }
    if (this.defaultStyle) this.defaultStyle = renameFonts(this.defaultStyle, renamed);
  }
}
