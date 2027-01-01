/** Forms for tests, made of the same parts that Acrobat writes. */
import { PDFArray, PDFDict, PDFName, PDFString, type PDFContext, type PDFDocument, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { helvetica, rawPdf } from './rawPdf';

type Literal = Parameters<PDFContext['obj']>[0];
type Entries = Record<string, unknown>;

export const string = (text: string): PDFString => PDFString.of(text);

export interface FormTools {
  context: PDFContext;
  /** A field that is not on a page itself. */
  field: (entries: Entries, parent?: PDFRef) => PDFRef;
  /** A place on a page: a field of its own, or one of `parent`. */
  widget: (entries: Entries, parent?: PDFRef) => PDFRef;
  /** A drawing of the given size, for appearances. */
  drawing: (content: string, width?: number, height?: number, resources?: Record<string, unknown>) => PDFRef;
}

/** Flags of fields. */
export const FLAG = { readOnly: 1, required: 1 << 1, multiline: 1 << 12, password: 1 << 13, noToggleToOff: 1 << 14, radio: 1 << 15, push: 1 << 16, combo: 1 << 17, edit: 1 << 18, multiSelect: 1 << 21, comb: 1 << 24 };

/** A document with the given widgets on its pages. */
export async function makeForm(pages: (tools: FormTools) => PDFRef[][], acroForm: Entries = {}): Promise<PDFDocument> {
  const isRoot = new Set<string>();
  const doc = await rawPdf((context) => {
    const add = (entries: Entries, parent?: PDFRef): PDFRef => {
      const ref = context.register(context.obj({ ...entries, ...(parent && { Parent: parent }) } as Literal) as PDFObject);
      const family = parent && context.lookup(parent);
      if (!(family instanceof PDFDict)) isRoot.add(String(ref));
      else family.set(PDFName.of('Kids'), context.obj([...(family.lookupMaybe(PDFName.of('Kids'), PDFArray)?.asArray() ?? []), ref]));
      return ref;
    };
    const tools: FormTools = {
      context,
      field: add,
      widget: (entries, parent) => add({ Type: 'Annot', Subtype: 'Widget', F: 4, ...entries }, parent),
      drawing: (content, width = 12, height = 12, Resources) => context.register(context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, width, height], ...(Resources && { Resources }) } as never)),
    };
    return pages(tools).map((Annots) => ({ content: '', extra: { Annots } }));
  });
  const { context } = doc;
  const fonts = { Helv: helvetica(context, 'PDFDocEncoding'), ZaDb: helvetica(context, undefined, 'ZapfDingbats') };
  doc.catalog.set(PDFName.of('AcroForm'), context.obj({ Fields: context.enumerateIndirectObjects().flatMap(([ref]) => (isRoot.has(String(ref)) ? [ref] : [])), DA: string('/Helv 12 Tf 0 g'), DR: { Font: fonts }, ...acroForm } as Literal) as PDFObject);
  return doc;
}

/** Something that a form does by itself. */
export const script = (code: string): Entries => ({ S: 'JavaScript', JS: string(code.replace(/[\\()]/g, '\\$&')) });

/** Says which fields a form works out, and in which order. */
export function ordered(doc: PDFDocument, ...names: string[]): PDFDocument {
  const form = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const find = (list: PDFArray, name: string): PDFRef | undefined => {
    for (const ref of list.asArray() as PDFRef[]) {
      const dict = doc.context.lookup(ref, PDFDict);
      if (dict.lookupMaybe(PDFName.of('T'), PDFString)?.asString() === name) return ref;
      const kids = dict.lookupMaybe(PDFName.of('Kids'), PDFArray);
      const below = kids && find(kids, name);
      if (below) return below;
    }
    return undefined;
  };
  form.set(PDFName.of('CO'), doc.context.obj(names.map((name) => find(form.lookup(PDFName.of('Fields'), PDFArray), name)!)));
  return doc;
}

/** The widgets of a page as they are in the file. */
export const widgetsOf = (doc: PDFDocument, page = 0): PDFDict[] => {
  const annots = doc.getPage(page).node.Annots()!;
  return annots.asArray().map((_, i) => annots.lookup(i, PDFDict));
};
