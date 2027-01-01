/** Saves what was done in the editor: answers in forms, changes of the document's own text and pictures, then everything that was added. */
import { BlendMode, LineCapStyle, PDFName, PDFStream, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, setGraphicsState, type PDFDocument, type PDFPage, type PDFRef } from '@cantoo/pdf-lib';
import { PdfToolError } from '../errors';
import { fillForm } from '../forms/fill';
import type { Answers } from '../forms/model';
import { changeNotes, opening } from '../notes/change';
import { followContents } from '../notes/follow';
import { NoteReader } from '../notes/read';
import { changeTextBoxes, readTexts } from '../notes/textBoxes';
import { BundledFonts } from '../text/bundledFonts';
import { FontStore } from '../text/content';
import { TextPainter } from '../text/drawAdded';
import { changePage } from '../text/rewrite';
import { embedPicture, type EngineFiles } from '../text/session';
import { forgetText, type MarkedPassage } from '../text/structure';
import { arrowHeadPath, arrowShaftEnd, markPath, markupBox, pointsToSvgPath, signatureToPoints, type DocumentEdits, type EditorObject, type LinkObject, type TextObject } from './annotations';
import type { ProgressFn } from './assemble';
import { clamp, parseHexColor, withDisplaySpace } from './drawing';
import { Flattener, type Layer } from './flatten';
import { applyMatrix, displayToUserMatrix, getPageGeometry } from './geometry';
import { shapeOf } from './layers';
import { loadPdf, savePdf, type PdfSource } from './load';

export async function exportEdits(source: PdfSource, edits: DocumentEdits, files: EngineFiles, progress: ProgressFn = () => undefined): Promise<Uint8Array> {
  const { objects, assets, pages: changes = {}, usedCodes = {}, isFinal = false } = edits;
  const { doc } = await loadPdf(source);
  const pages = doc.getPages();
  const bundled = new BundledFonts(files.loadFontFile);
  const painter = new TextPainter(doc, bundled);
  const pictures = new Map<string, PDFRef>();
  const embed = async (id: string): Promise<void> => {
    if (pictures.has(id)) return;
    const file = assets[id];
    if (!file) throw new PdfToolError('INVALID_INPUT', 'An inserted image is missing.');
    pictures.set(id, await embedPicture(doc, file));
  };

  const changed = Object.entries(changes).filter(([, { blocks, images }]) => blocks?.length || images?.length);
  const byPage = new Map<number, EditorObject[]>();
  for (const object of objects) if (pages[object.page]) byPage.set(object.page, [...(byPage.get(object.page) ?? []), object]);
  const shown = isFinal ? pages.keys() : byPage.keys();
  const steps = changed.length + (isFinal ? pages.length : byPage.size);
  let done = 0;

  const fonts = new FontStore(files.loadCMap, usedCodes);
  await fillForm(doc, Object.assign({}, ...Object.values(changes).map(({ fields }) => fields)) as Answers, fonts, bundled);
  const notes = new NoteReader(doc);
  const deleted = Object.entries(changes).flatMap(([page, change]) => changeNotes(doc, Number(page), notes, change.notes ?? []));
  const passages: MarkedPassage[] = [];
  for (const [page, change] of changed) {
    for (const { replacement } of change.images ?? []) if (replacement) await embed(replacement.picture);
    const texts = await readTexts(doc, Number(page), notes, fonts);
    const above = await changeTextBoxes(doc, Number(page), texts, change.blocks ?? [], fonts, bundled);
    const own = await changePage(doc, Number(page), change, fonts, bundled, pictures, texts);
    passages.push(...above.passages, ...own.passages);
    deleted.push(...above.gone, ...followContents(doc, Number(page), notes, own.moves, change.notes).gone);
    progress(++done / steps);
  }
  forgetText(doc, passages);
  const flattener = new Flattener(doc, fonts, bundled, isFinal);
  const layerOf = (object: EditorObject): Layer => ({ shape: shapeOf(object, (text) => painter.size(text)), isOpaque: isOpaque(object, doc, pictures) });
  for (const index of shown) {
    const list = byPage.get(index) ?? [];
    for (const object of list) {
      if (object.type === 'image') await embed(object.assetId);
      if (object.type === 'text') await painter.prepare(object);
    }
    await flattener.settle(index, list.filter(({ type }) => type !== 'link').map(layerOf));
    if (list.length) withDisplaySpace(pages[index]!, (g) => {
      for (const object of list) {
        if (object.type === 'text') painter.draw(pages[index]!, object, object.x, g.height - object.y, clamp(object.opacity, 0.05, 1));
        else drawObjectOnPage(pages[index]!, g.height, object, pictures);
      }
    });
    progress(++done / steps);
  }
  flattener.finish(deleted);
  bundled.finish(doc);
  return savePdf(doc);
}

/** Whether nothing can be seen through something that was added. */
function isOpaque(object: EditorObject, doc: PDFDocument, pictures: ReadonlyMap<string, PDFRef>): boolean {
  if (object.opacity < 0.95) return false;
  if (object.type !== 'image') return object.type === 'whiteout' || ((object.type === 'rect' || object.type === 'ellipse') && object.fill !== null);
  const picture = doc.context.lookup(pictures.get(object.assetId));
  return picture instanceof PDFStream && !picture.dict.has(PDFName.of('SMask'));
}

function drawObjectOnPage(
  page: PDFPage,
  H: number,
  obj: Exclude<EditorObject, TextObject>,
  pictures: ReadonlyMap<string, PDFRef>,
): void {
  const opacity = clamp(obj.opacity, 0.05, 1);
  switch (obj.type) {
    case 'draw': {
      const path = pointsToSvgPath(obj.points);
      if (path) page.drawSvgPath(path, { x: 0, y: H, borderColor: parseHexColor(obj.color), borderWidth: clamp(obj.width, 0.25, 100), borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
      break;
    }
    case 'signature': {
      const color = parseHexColor(obj.color);
      const width = Math.max(0.4, obj.h * obj.strokeRatio);
      for (const stroke of obj.strokes) {
        const path = pointsToSvgPath(signatureToPoints(obj, stroke));
        if (path) page.drawSvgPath(path, { x: 0, y: H, borderColor: color, borderWidth: width, borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
      }
      break;
    }
    case 'rect': {
      page.drawRectangle({
        x: obj.x,
        y: H - obj.y - obj.h,
        width: obj.w,
        height: obj.h,
        ...(obj.fill ? { color: parseHexColor(obj.fill), opacity } : {}),
        ...(obj.stroke ? { borderColor: parseHexColor(obj.stroke), borderWidth: clamp(obj.strokeWidth, 0.25, 100), borderOpacity: opacity } : { borderWidth: 0 }),
      });
      break;
    }
    case 'ellipse': {
      page.drawEllipse({
        x: obj.x + obj.w / 2,
        y: H - obj.y - obj.h / 2,
        xScale: obj.w / 2,
        yScale: obj.h / 2,
        ...(obj.fill ? { color: parseHexColor(obj.fill), opacity } : {}),
        ...(obj.stroke ? { borderColor: parseHexColor(obj.stroke), borderWidth: clamp(obj.strokeWidth, 0.25, 100), borderOpacity: opacity } : { borderWidth: 0 }),
      });
      break;
    }
    case 'line':
    case 'arrow': {
      const color = parseHexColor(obj.color);
      const thickness = clamp(obj.width, 0.25, 100);
      const [ex, ey] = obj.type === 'arrow' ? arrowShaftEnd(obj) : [obj.x2, obj.y2];
      page.drawLine({ start: { x: obj.x1, y: H - obj.y1 }, end: { x: ex, y: H - ey }, thickness, color, opacity, lineCap: LineCapStyle.Round });
      if (obj.type === 'arrow') page.drawSvgPath(arrowHeadPath(obj), { x: 0, y: H, color, opacity });
      break;
    }
    case 'highlight': {
      const color = parseHexColor(obj.color, parseHexColor('#ffe066'));
      for (const area of obj.areas) {
        const { x, y, w, h } = markupBox(obj, area);
        page.drawRectangle({ x, y: H - y - h, width: w, height: h, color, opacity, borderWidth: 0, ...(!obj.line && { blendMode: BlendMode.Multiply }) });
      }
      break;
    }
    case 'whiteout': {
      page.drawRectangle({ x: obj.x, y: H - obj.y - obj.h, width: obj.w, height: obj.h, color: parseHexColor(obj.color, parseHexColor('#ffffff')), opacity, borderWidth: 0 });
      break;
    }
    case 'mark': {
      const { path, width } = markPath(obj);
      const color = parseHexColor(obj.color);
      if (width === undefined) page.drawSvgPath(path, { x: 0, y: H, color, opacity });
      else page.drawSvgPath(path, { x: 0, y: H, borderColor: color, borderWidth: width, borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
      break;
    }
    case 'link': {
      addLink(page, obj, H);
      break;
    }
    case 'image': {
      const state = page.node.newExtGState('UG', page.doc.context.obj({ Type: 'ExtGState', ca: opacity }));
      const name = page.node.newXObject('UX', pictures.get(obj.assetId)!);
      page.pushOperators(pushGraphicsState(), setGraphicsState(state), concatTransformationMatrix(obj.w, 0, 0, obj.h, obj.x, H - obj.y - obj.h), drawObject(name), popGraphicsState());
      break;
    }
  }
}

function addLink(page: PDFPage, { x, y, w, h, url }: LinkObject, H: number): void {
  const { context } = page.doc;
  const action = opening(context, url);
  if (!action) return;
  const toPage = displayToUserMatrix(getPageGeometry(page));
  const [x0, y0] = applyMatrix(toPage, x, H - y - h);
  const [x1, y1] = applyMatrix(toPage, x + w, H - y);
  const rect = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  page.node.addAnnot(context.register(context.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], F: 4, A: action })));
}
