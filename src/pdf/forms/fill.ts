/** Writes answers into a form: what its fields hold, and how every page shows it. */
import { PDFBool, PDFHexString, PDFName, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import type { BundledFonts } from '../text/bundledFonts';
import type { FontStore } from '../text/content';
import { getArray, getDict, name } from '../text/pdfObjects';
import { AnswerPainter, stateName } from './appearance';
import { FormReader, PageWidget, allWidgets, pageWidgets } from './fields';
import type { Answers, FieldValue } from './model';

const written = (text: string): PDFObject => PDFHexString.fromText(text.replaceAll('\n', '\r'));
const answerTo = (answers: Answers, field: string): FieldValue | undefined => (Object.hasOwn(answers, field) ? answers[field] : undefined);

/** Fills in the whole document. Returns the letters that could not be drawn. */
export async function fillForm(doc: PDFDocument, answers: Answers, fonts: FontStore, bundled: BundledFonts): Promise<string[]> {
  if (Object.keys(answers).length === 0) return [];
  const painter = new AnswerPainter(doc, new FormReader(doc, fonts), bundled);
  for (let page = 0; page < doc.getPageCount(); page++) {
    for (const widget of allWidgets(doc, page)) {
      const value = answerTo(answers, widget.name);
      if (!value) continue;
      if (widget.hasRoom) for (const [key, object] of Object.entries(await painter.draw(widget, value))) widget.dict.set(name(key), object);
      store(widget, value);
    }
  }
  const form = getDict(doc.catalog, 'AcroForm');
  // A second version of the form, with the old answers.
  form?.delete(PDFName.of('XFA'));
  // Viewers may have a font that is missing here.
  if (painter.missing.size) form?.set(PDFName.of('NeedAppearances'), PDFBool.True);
  return [...painter.missing];
}

/** Draws what the form leaves to viewers on some pages, so that they do not have to do it any more. */
export async function drawAnswers(doc: PDFDocument, pages: Iterable<number>, fonts: FontStore, bundled: BundledFonts): Promise<void> {
  const reader = new FormReader(doc, fonts);
  const painter = new AnswerPainter(doc, reader, bundled);
  for (const page of pages) {
    for (const widget of pageWidgets(doc, page)) {
      if (!reader.isRedrawn && !reader.isLeftToViewers(widget)) continue;
      for (const [key, object] of Object.entries(await painter.draw(widget, widget.value, reader.isRedrawn))) widget.dict.set(name(key), object);
    }
  }
  const form = getDict(doc.catalog, 'AcroForm');
  // Viewers may have a font that is missing here.
  if (painter.missing.size) form?.set(PDFName.of('NeedAppearances'), PDFBool.True);
  else form?.delete(PDFName.of('NeedAppearances'));
}

/** Shows answers on a page, new ones and those that the form does not draw itself. The page gets copies of its fields, and the form stays as it is. */
export async function showAnswers(doc: PDFDocument, page: number, answers: Answers, reader: FormReader, bundled: BundledFonts): Promise<void> {
  const { node } = doc.getPage(page);
  const list = getArray(node, 'Annots')?.asArray() ?? [];
  const painter = new AnswerPainter(doc, reader, bundled);
  const shown: PDFObject[] = [];
  for (const [i, entry] of list.entries()) {
    const widget = PageWidget.read(doc.context.lookup(entry), `#${page}/${i}`);
    const value = widget && !widget.isHidden && (answerTo(answers, widget.name) ?? (reader.isLeftToViewers(widget) ? widget.value : undefined));
    if (!value) {
      shown.push(entry);
      continue;
    }
    const copy = widget.dict.clone(doc.context);
    for (const [key, object] of Object.entries(await painter.draw(widget, value))) copy.set(name(key), object);
    if (widget.isBox) copy.set(PDFName.of('V'), stateName(value[0] ?? 'Off'));
    shown.push(copy);
  }
  if (shown.some((entry, i) => entry !== list[i])) node.set(PDFName.of('Annots'), doc.context.obj(shown));
}

function store(widget: PageWidget, value: FieldValue): void {
  const { owner, kind, options } = widget;
  const set = (key: string, object: PDFObject | undefined): void => {
    // Nothing below the field may say something else.
    for (const dict of [...widget.below, owner]) dict.delete(name(key));
    if (object) owner.set(name(key), object);
  };
  if (widget.isBox) return set('V', stateName(value[0] ?? 'Off'));
  // The same answer with formatting.
  set('RV', undefined);
  if (kind === 'text') return set('V', written(value[0] ?? ''));
  const chosen = options.flatMap((option, i) => (value.includes(option.value) ? [i] : []));
  const isKnown = chosen.length >= value.length;
  const all = (isKnown ? chosen.map((i) => options[i]!.value) : value).map(written);
  set('V', all.length > 1 ? owner.context.obj(all) : (all[0] ?? written('')));
  set('I', isKnown && chosen.length ? owner.context.obj(chosen) : undefined);
}
