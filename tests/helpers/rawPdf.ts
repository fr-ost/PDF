/** Builds PDFs from raw drawing instructions, for tests of the text editor. */
import { PDFDocument, PDFName, PDFString, type PDFContext, type PDFObject, type PDFRef } from '@cantoo/pdf-lib';
import { TrueTypeFont, subsetTrueType } from '@/pdf/text/trueType';
import { standardFont } from './fonts';
import { textWidth } from './typeset';

type Literal = Parameters<PDFContext['obj']>[0];

export interface RawPage {
  content: string | Uint8Array | string[];
  resources?: Record<string, unknown>;
  mediaBox?: number[];
  rotate?: number;
  extra?: Record<string, unknown>;
}

/** `resources` and `extra` take pdf-lib literals: strings are names, refs and objects pass through. */
export async function rawPdf(build: (context: PDFContext) => RawPage[] | Promise<RawPage[]>): Promise<PDFDocument> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const { context } = doc;
  for (const spec of await build(context)) {
    const page = doc.addPage([612, 792]);
    if (spec.mediaBox) page.node.set(PDFName.of('MediaBox'), context.obj(spec.mediaBox));
    if (spec.rotate) page.node.set(PDFName.of('Rotate'), context.obj(spec.rotate));
    page.node.set(PDFName.of('Resources'), context.obj((spec.resources ?? {}) as Literal) as PDFObject);
    const streams = (Array.isArray(spec.content) ? spec.content : [spec.content]).map((text) => context.register(context.flateStream(typeof text === 'string' ? latin1(text) : text)));
    page.node.set(PDFName.of('Contents'), streams.length === 1 ? streams[0]! : context.obj(streams));
    for (const [key, value] of Object.entries(spec.extra ?? {})) page.node.set(PDFName.of(key), context.obj(value as Literal) as PDFObject);
  }
  // Reload, so that the document is in the state a file from disk would be in.
  return PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
}

export const latin1 = (text: string): Uint8Array => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

export function helvetica(context: PDFContext, encoding: unknown = 'WinAnsiEncoding', name = 'Helvetica'): PDFRef {
  return context.register(context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: name, ...(encoding ? { Encoding: encoding } : {}) } as Literal) as PDFObject);
}

const hex4 = (n: number): string => n.toString(16).padStart(4, '0').toUpperCase();

/**
 * Embeds Liberation Sans the way word processors do: a Type 0 font with only
 * the letters of `letters`, two-byte glyph codes and a ToUnicode map.
 * `whole` embeds the complete font program, `widths` replaces widths in
 * thousandths of the size, and `reads` what the map says about letters.
 * Returns the font and a function that encodes text for it.
 */
export async function subsetFont(
  context: PDFContext,
  letters: string,
  options: { file?: string; name?: string; toUnicode?: boolean; flags?: number; whole?: boolean; widths?: Record<string, number>; reads?: Record<string, string>; vertical?: boolean } = {},
): Promise<{ ref: PDFRef; encode: (text: string) => string }> {
  const data = await standardFont(options.file ?? 'LiberationSans-Regular.ttf');
  const font = TrueTypeFont.parse(data)!;
  const glyph = (c: string): number => font.glyphForUnicode(c.codePointAt(0)!);
  const chars = [...new Set(letters)];
  const file = context.register(context.flateStream(options.whole ? data : subsetTrueType(data, new Set(chars.map(glyph)))!));
  const name = `ABCDEF+${options.name ?? 'LiberationSans'}`;
  const descriptor = context.register(
    context.obj({
      Type: 'FontDescriptor', FontName: name, Flags: options.flags ?? 32, FontBBox: [-543, -303, 1300, 979], ItalicAngle: 0,
      Ascent: 905, Descent: -211, CapHeight: 729, StemV: 80, FontFile2: file,
    } as Literal) as PDFObject,
  );
  const widths = chars.flatMap((c) => [glyph(c), [options.widths?.[c] ?? Math.round((font.advance(glyph(c)) / font.unitsPerEm) * 1000)]]);
  const descendant = context.register(
    context.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name, FontDescriptor: descriptor, CIDToGIDMap: 'Identity', DW: 1000, W: widths,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
    } as Literal) as PDFObject,
  );
  const map = `1 begincodespacerange <0000> <FFFF> endcodespacerange ${chars.length} beginbfchar ${chars
    .map((c) => `<${hex4(glyph(c))}> <${[...(options.reads?.[c] ?? c)].map((u) => hex4(u.charCodeAt(0))).join('')}>`)
    .join(' ')} endbfchar`;
  const ref = context.register(
    context.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: options.vertical ? 'Identity-V' : 'Identity-H', DescendantFonts: [descendant],
      ...(options.toUnicode === false ? {} : { ToUnicode: context.register(context.flateStream(latin1(map))) }),
    } as Literal) as PDFObject,
  );
  return { ref, encode: (text) => `<${[...text].map((c) => hex4(glyph(c))).join('')}>` };
}

/**
 * A font of drawn letters, the way TeX and scanners write them: `perEm` units
 * of its own make up the height of an ordinary font. Letters are plain boxes.
 */
export function drawnFont(
  context: PDFContext,
  letters: string,
  perEm: number,
  options: { matrix?: number[]; name?: (letter: string) => string; toUnicode?: boolean; width?: (letter: string) => number } = {},
): PDFRef {
  const chars = [...new Set(letters)].sort();
  const names = new Map(chars.map((c) => [c, options.name?.(c) ?? `letter${c.charCodeAt(0)}`]));
  const width = options.width ?? ((c: string): number => textWidth(c, perEm));
  const procs = chars.map((c) => {
    const [bottom, top] = [/[gjpqy]/.test(c) ? -0.21 : 0, /[acegmnopqrsuvwxyz]/.test(c) ? 0.45 : /[a-zA-Z0-9]/.test(c) ? 0.7 : 0.1].map((v) => v * perEm) as [number, number];
    const right = width(c) * 0.9;
    const drawing = c === ' ' ? `${width(c)} 0 d0` : `${width(c)} 0 0 ${bottom} ${right} ${top} d1 0 ${bottom} ${right} ${top - bottom} re f`;
    return [names.get(c)!, context.register(context.flateStream(latin1(drawing)))] as const;
  });
  const [first, last] = [chars[0]!.charCodeAt(0), chars.at(-1)!.charCodeAt(0)];
  const map = `1 begincodespacerange <00> <FF> endcodespacerange ${chars.length} beginbfchar ${chars.map((c) => `<${c.charCodeAt(0).toString(16).padStart(2, '0')}> <${hex4(c.charCodeAt(0))}>`).join(' ')} endbfchar`;
  return context.register(
    context.obj({
      Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, 0, 0], FontMatrix: options.matrix ?? [1, 0, 0, 1, 0, 0], CharProcs: Object.fromEntries(procs),
      Encoding: { Type: 'Encoding', Differences: chars.flatMap((c) => [c.charCodeAt(0), names.get(c)!]) }, FirstChar: first, LastChar: last,
      Widths: Array.from({ length: last - first + 1 }, (_, i) => (names.has(String.fromCharCode(first + i)) ? width(String.fromCharCode(first + i)) : 0)),
      ...(options.toUnicode === false ? {} : { ToUnicode: context.register(context.flateStream(latin1(map))) }),
    } as Literal) as PDFObject,
  );
}
