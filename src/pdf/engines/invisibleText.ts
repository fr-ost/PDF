/**
 * Text that is not seen but can be found and copied, on pages that are
 * pictures. The standard fonts only have Western European letters. Everything
 * else is written in a font without any: it knows how wide its characters are
 * and what they stand for.
 */
import {
  PDFHexString,
  PDFString,
  StandardFonts,
  TextRenderingMode,
  beginText,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFontAndSize,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  type PDFContext,
  type PDFDocument,
  type PDFFont,
  type PDFObject,
  type PDFPage,
  type PDFRef,
} from '@cantoo/pdf-lib';
import { toUnicodeMap } from '../text/bundledFonts';
import { boxFont } from '../text/trueType';
import { isWinAnsiChar } from '../winAnsi';
import { widthOf } from './drawing';
import type { RedactionTextItem } from './redact';

const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;

/**
 * The characters from left to right, as letters are drawn. Readers of a file
 * turn Hebrew and Arabic around, except for the numbers and the words of other
 * scripts in them.
 */
export function visualOrder(text: string): string[] {
  const chars = [...text];
  if (!chars.some((char) => RIGHT_TO_LEFT.test(char))) return chars;
  const out: string[] = [];
  const isOther = (char: string | undefined): boolean => char !== undefined && /[\p{L}\p{N}]/u.test(char) && (!RIGHT_TO_LEFT.test(char) || /\p{Nd}/u.test(char));
  for (let i = chars.length; i > 0; ) {
    let from = i - 1;
    if (isOther(chars[from])) {
      // All of it, such as "PDF 2.0", up to the next letter of the script around it.
      for (let k = from - 1; k >= 0 && (isOther(chars[k]) || !RIGHT_TO_LEFT.test(chars[k]!)); k--) if (isOther(chars[k])) from = k;
    }
    out.push(...chars.slice(from, i));
    i = from;
  }
  return out;
}

/** In thousandths of the size. Only how wide the characters of a line are compared to each other matters: it gets the right width as a whole. */
function typicalWidth(char: string): number {
  if (/[\p{M}\p{Cf}]/u.test(char)) return 0;
  if (/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]|\p{Extended_Pictographic}/u.test(char) || char > '\u{1f000}') return 1000;
  return /\s/.test(char) ? 280 : /\p{Lu}/u.test(char) ? 700 : 550;
}

export class InvisibleText {
  private readonly context: PDFContext;
  private standard: PDFFont | undefined;
  private blank: { ref: PDFRef; codes: Map<string, number> } | undefined;

  constructor(private readonly doc: PDFDocument) {
    this.context = doc.context;
  }

  async write(page: PDFPage, items: readonly RedactionTextItem[]): Promise<void> {
    const names = new Map<PDFRef, ReturnType<typeof page.node.newFontDictionary>>();
    for (const item of items) {
      const text = item.text.replace(/\s/g, ' ');
      if (!text.trim() || !(item.height > 0) || !(item.width > 0)) continue;
      const { ref, width, codes } = [...text].every(isWinAnsiChar) ? await this.western(text) : this.other(text);
      if (!(width > 0)) continue;
      const k = Math.min(20, Math.max(0.05, item.width / (width * item.height)));
      const c = Math.cos(item.angle);
      const s = Math.sin(item.angle);
      if (!names.has(ref)) names.set(ref, page.node.newFontDictionary('F', ref));
      page.pushOperators(
        pushGraphicsState(),
        beginText(),
        setFontAndSize(names.get(ref)!, item.height),
        setTextRenderingMode(TextRenderingMode.Invisible),
        setTextMatrix(c * k, s * k, -s, c, item.x, item.y),
        showText(codes),
        endText(),
        popGraphicsState(),
      );
    }
  }

  private async western(text: string): Promise<{ ref: PDFRef; width: number; codes: PDFHexString }> {
    const font = (this.standard ??= await this.doc.embedFont(StandardFonts.Helvetica));
    return { ref: font.ref, width: widthOf(font, text), codes: font.encodeText(text) };
  }

  private other(text: string): { ref: PDFRef; width: number; codes: PDFHexString } {
    const { ref, codes } = (this.blank ??= { ref: this.context.nextRef(), codes: new Map() });
    const chars = visualOrder(text);
    for (const char of chars) if (!codes.has(char)) codes.set(char, codes.size + 1);
    return {
      ref,
      width: chars.reduce((sum, char) => sum + typicalWidth(char), 0) / 1000,
      codes: PDFHexString.of(chars.map((char) => codes.get(char)!.toString(16).padStart(4, '0')).join('')),
    };
  }

  /** Writes the font into the document. Call once, after all pages. */
  finish(): void {
    if (!this.blank) return;
    const { context } = this;
    const { ref, codes } = this.blank;
    const register = (value: Record<string, unknown>): PDFRef => context.register(context.obj(value as Parameters<PDFContext['obj']>[0]) as PDFObject);
    const widths = [...codes.keys()].map(typicalWidth);
    const boxes = [...new Set(widths)].filter((width) => width > 0);
    const program = boxFont(boxes);
    const glyphs = new Uint8Array(2 * (widths.length + 1));
    widths.forEach((width, i) => (glyphs[2 * i + 3] = boxes.indexOf(width) + 1));
    const BaseFont = 'Invisible';
    const descendant = register({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont, DW: 1000, W: [1, widths],
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      CIDToGIDMap: context.register(context.flateStream(glyphs)),
      FontDescriptor: register({
        Type: 'FontDescriptor', FontName: BaseFont, Flags: 4, FontBBox: [0, -200, 1000, 800], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80,
        FontFile2: context.register(context.flateStream(program, { Length1: program.length })),
      }),
    });
    const ToUnicode = context.register(context.flateStream(toUnicodeMap(Array.from(codes, ([char, code]) => [code, char]))));
    context.assign(ref, context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont, Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode }) as PDFObject);
  }
}
