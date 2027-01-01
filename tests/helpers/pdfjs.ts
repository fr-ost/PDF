/** PDF.js (Node build) helpers used to verify engine output independently of pdf-lib. */
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { resolve } from 'node:path';
import { findOnPage } from '../../src/pdf/pageSearch';
import type { Area } from '../../src/pdf/redaction';
import { textFinder, type SearchOptions } from '../../src/pdf/textSearch';

const root = resolve(import.meta.dirname, '../../node_modules/pdfjs-dist');

export async function openWithPdfjs(bytes: Uint8Array, password?: string) {
  return pdfjs.getDocument({
    data: bytes.slice(),
    password,
    standardFontDataUrl: `${root}/standard_fonts/`,
    cMapUrl: `${root}/cmaps/`,
    wasmUrl: `${root}/wasm/`,
    verbosity: 0,
  }).promise;
}

/** The text of a page by font and size, such as { 'Arimo-Bold 24': 'Title' }. */
export async function textByFont(bytes: Uint8Array, pageNumber = 1): Promise<Record<string, string>> {
  const document = await pdfjs.getDocument({ data: bytes.slice(), fontExtraProperties: true, verbosity: 0 }).promise;
  const page = await document.getPage(pageNumber);
  // Fonts are known as soon as the page was read as a whole.
  await page.getOperatorList();
  const texts: Record<string, string> = {};
  for (const item of (await page.getTextContent()).items) {
    if (!('str' in item) || !item.str) continue;
    const { name } = page.commonObjs.get(item.fontName) as { name: string };
    const key = `${name.replace(/^[A-Z]{6}\+/, '')} ${Math.round((item.transform as number[])[3]!)}`;
    texts[key] = (texts[key] ?? '') + item.str;
  }
  await document.loadingTask.destroy();
  return texts;
}

export async function extractText(bytes: Uint8Array, password?: string): Promise<string[]> {
  const doc = await openWithPdfjs(bytes, password);
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  await doc.loadingTask.destroy();
  return out;
}

/** The text boxes above a page: their lines as they are drawn, without the empty ones, their place, and what the file says that someone typed. */
export async function textBoxesIn(bytes: Uint8Array, pageNumber = 1): Promise<{ lines: string[]; rect: number[]; text: string }[]> {
  const doc = await openWithPdfjs(bytes);
  const annotations = await (await doc.getPage(pageNumber)).getAnnotations();
  await doc.loadingTask.destroy();
  return annotations.filter(({ subtype }) => subtype === 'FreeText').map(({ textContent, rect, contentsObj }) => ({ lines: (textContent ?? []).filter(Boolean), rect, text: contentsObj.str }));
}

/** Searches a page as the Redact tool does: the areas of each match, in points from the top left. */
export async function findInPdf(bytes: Uint8Array, query: string, options: Partial<SearchOptions> = {}, pageNumber = 1): Promise<Area[][]> {
  const doc = await openWithPdfjs(bytes);
  const [matches] = await findOnPage(await doc.getPage(pageNumber), pdfjs.OPS, [textFinder(query, { caseSensitive: false, wholeWord: false, ...options })]);
  await doc.loadingTask.destroy();
  return matches!;
}

export async function pageInfo(bytes: Uint8Array): Promise<{ width: number; height: number; rotation: number }[]> {
  const doc = await openWithPdfjs(bytes);
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    out.push({ width: Math.round(vp.width), height: Math.round(vp.height), rotation: page.rotate });
  }
  await doc.loadingTask.destroy();
  return out;
}

/** Renders a page and returns a pixel sampler (display coordinates, y-down, points). */
export async function renderPage(bytes: Uint8Array, pageNumber = 1, scale = 1) {
  const doc = await openWithPdfjs(bytes);
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  await doc.loadingTask.destroy();
  return {
    width: canvas.width,
    height: canvas.height,
    /** Red, green, blue and opacity of all pixels. */
    data,
    pixel(x: number, y: number): [number, number, number] {
      const px = Math.min(canvas.width - 1, Math.max(0, Math.round(x * scale)));
      const py = Math.min(canvas.height - 1, Math.max(0, Math.round(y * scale)));
      const i = (py * canvas.width + px) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!];
    },
  };
}
