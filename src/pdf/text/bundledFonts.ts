/** Embeds the bundled fonts in a document: each one once, with only the letters that are used. */
import { PDFString, type PDFContext, type PDFDocument, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { bundledFace, type BundledFace } from './bundled';
import type { EncodedGlyph } from './pdfFont';
import { TrueTypeFont, subsetTrueType } from './trueType';

/** What new text needs from a font: one of the document or a bundled one. */
export interface WritableFont {
  readonly key: string;
  readonly vertical: boolean;
  /** Size of the letters at font size 1. */
  readonly em: number;
  encode(text: string, ligatures?: boolean): EncodedGlyph[] | undefined;
}

type Literal = Parameters<PDFContext['obj']>[0];

/** Characters that may look like another one when the font does not have them. */
const FALLBACKS: Record<string, string> = { '\u00a0': ' ', '\u00ad': '-', '\u2010': '-', '\u2011': '-', '\u202f': ' ', '\u2212': '\u2013', '\u02bc': '\u2019' };

export class BundledFont implements WritableFont {
  readonly vertical = false;
  readonly em = 1;
  readonly key: string;
  readonly ascent: number;
  readonly descent: number;
  private readonly used = new Map<number, string>();
  private ref: PDFRef | undefined;

  constructor(
    readonly face: BundledFace,
    private readonly data: Uint8Array,
    private readonly font: TrueTypeFont,
  ) {
    this.key = face.id;
    this.ascent = font.ascent / font.unitsPerEm;
    this.descent = font.descent / font.unitsPerEm;
  }

  private width(glyph: number): number {
    return Math.round((this.font.advance(glyph) * 1000) / this.font.unitsPerEm) / 1000;
  }

  encode(text: string): EncodedGlyph[] | undefined {
    const out: EncodedGlyph[] = [];
    for (const char of text.normalize('NFC')) {
      const shown = this.font.glyphForUnicode(char.codePointAt(0)!) ? char : (FALLBACKS[char] ?? '\0');
      const code = this.font.glyphForUnicode(shown.codePointAt(0)!);
      if (!code) return undefined;
      out.push({ code, length: 2, text: shown, width: this.width(code) });
    }
    return out;
  }

  writableTexts(): Map<string, number> {
    const widths = new Map<string, number>();
    for (const cp of this.font.characters()) widths.set(String.fromCodePoint(cp), this.width(this.font.glyphForUnicode(cp)));
    for (const [char, other] of Object.entries(FALLBACKS)) {
      const width = widths.get(other);
      if (width !== undefined && !widths.has(char)) widths.set(char, width);
    }
    return widths;
  }

  /** The font object of the document. It is written when the document is finished. */
  object(context: PDFContext): PDFRef {
    return (this.ref ??= context.nextRef());
  }

  /** Marks glyphs as drawn, so that they get into the file. */
  use(glyphs: readonly EncodedGlyph[]): void {
    for (const { code, text } of glyphs) if (!this.used.has(code)) this.used.set(code, text);
  }

  embed(context: PDFContext): void {
    if (!this.ref) return;
    const glyphs = [...this.used.keys()].sort((a, b) => a - b);
    const { font, face } = this;
    const em = (value: number): number => Math.round((value * 1000) / font.unitsPerEm);
    const style = `${face.bold ? 'Bold' : ''}${face.italic ? 'Italic' : ''}`;
    const name = `${subsetTag(glyphs)}+${face.family.replaceAll(' ', '')}${style ? `-${style}` : ''}`;
    const program = subsetTrueType(this.data, new Set(glyphs)) ?? this.data;
    const register = (value: Record<string, unknown>): PDFRef => context.register(context.obj(value as Literal) as PDFObject);
    const descriptor = register({
      Type: 'FontDescriptor', FontName: name,
      Flags: 32 | (face.mono ? 1 : 0) | (face.serif ? 2 : 0) | (face.italic ? 64 : 0) | (face.bold ? 1 << 18 : 0),
      FontBBox: [-500, em(font.descent), 2000, em(font.ascent)], ItalicAngle: face.italic ? -12 : 0,
      Ascent: em(font.ascent), Descent: em(font.descent), CapHeight: 700, StemV: face.bold ? 140 : 80,
      FontFile2: context.register(context.flateStream(program, { Length1: program.length })),
    });
    const descendant = register({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, FontDescriptor: descriptor, CIDToGIDMap: 'Identity', DW: 1000,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      W: glyphs.flatMap((glyph) => [glyph, [Math.round(this.width(glyph) * 1000)]]),
    });
    const toUnicode = context.register(context.flateStream(toUnicodeMap(glyphs.map((glyph) => [glyph, this.used.get(glyph)!]))));
    context.assign(this.ref, context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: toUnicode } as Literal) as PDFObject);
  }
}

/** The bundled fonts one document uses. */
export class BundledFonts {
  private readonly fonts = new Map<string, Promise<BundledFont | undefined>>();
  private readonly loaded: BundledFont[] = [];

  constructor(private readonly load: (file: string) => Promise<Uint8Array>) {}

  get(id: string): Promise<BundledFont | undefined> {
    let font = this.fonts.get(id);
    if (!font) this.fonts.set(id, (font = this.open(id)));
    return font;
  }

  private async open(id: string): Promise<BundledFont | undefined> {
    const face = bundledFace(id);
    if (!face) return undefined;
    const data = await this.load(face.file);
    const program = TrueTypeFont.parse(data);
    if (!program) return undefined;
    const font = new BundledFont(face, data, program);
    this.loaded.push(font);
    return font;
  }

  /** Writes the fonts into the document. Call once, after all pages have been changed. */
  finish(doc: PDFDocument): void {
    for (const font of this.loaded) font.embed(doc.context);
  }
}

/** Six capitals that tell different subsets of one font apart. */
function subsetTag(glyphs: readonly number[]): string {
  let hash = 17;
  for (const glyph of glyphs) hash = (hash * 31 + glyph) % 308_915_776;
  return Array.from({ length: 6 }, (_, i) => String.fromCharCode(65 + (Math.floor(hash / 26 ** i) % 26))).join('');
}

export function toUnicodeMap(entries: (readonly [code: number, text: string])[]): string {
  const hex = (n: number): string => n.toString(16).padStart(4, '0').toUpperCase();
  const blocks: string[] = [];
  for (let i = 0; i < entries.length; i += 100) {
    const part = entries.slice(i, i + 100);
    blocks.push(`${part.length} beginbfchar\n${part.map(([code, text]) => `<${hex(code)}> <${Array.from({ length: text.length }, (_, k) => hex(text.charCodeAt(k))).join('')}>`).join('\n')}\nendbfchar`);
  }
  return [
    '/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap', '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def', '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange', ...blocks,
    'endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end',
  ].join('\n');
}

