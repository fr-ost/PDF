/** Writes added text on a page with the bundled fonts. */
import { PDFDict, PDFName, PDFNumber, PDFOperator, type PDFDocument, type PDFPage, type PDFRef } from '@cantoo/pdf-lib';
import { layoutAdded, type AddedLayout } from './addedText';
import { BundledFont, type BundledFonts } from './bundledFonts';
import { decorationsOf } from './decorations';
import { HEAVY_OUTLINE, type AddedText, type StyleInfo } from './model';
import { StringBuilder, Typesetter, fillOperator } from './typesetting';
import type { EncodedGlyph } from './pdfFont';
import { num } from './units';

interface Run {
  style: StyleInfo;
  font: BundledFont;
  t: number;
  items: { glyph: EncodedGlyph; s: number }[];
}

export class TextPainter {
  private readonly typesetter: Typesetter;
  private readonly fonts = new Map<string, BundledFont>();

  constructor(
    private readonly doc: PDFDocument,
    private readonly bundled: BundledFonts,
  ) {
    this.typesetter = new Typesetter((id) => bundled.get(id), []);
  }

  /** Loads what is needed to draw a text. */
  async prepare({ chars, styles }: AddedText): Promise<void> {
    for (const { font } of styles) {
      const face = await this.bundled.get(font);
      if (face) this.fonts.set(font, face);
    }
    for (const { text, style } of chars) {
      const font = this.fonts.get(styles[style]!.font);
      if (font) for (const part of [text, ' ']) await this.typesetter.prepare(font, part);
    }
  }

  /** Adds a prepared text to a page whose coordinate system has been set up: `x` and `y` are its top left corner, y points upwards. */
  draw(page: PDFPage, text: AddedText, x: number, y: number, opacity: number): void {
    if (!text.chars.some((char) => char.text.trim())) return;
    const layout = this.size(text);
    const out = [`1 0 0 1 ${num(x)} ${num(y - layout.ascent)} cm`];
    const names = new Map<string, PDFName>();
    const nameOf = (key: string, add: () => PDFName): PDFName => names.get(key) ?? names.set(key, add()).get(key)!;
    const alpha = (value: number): string => (value >= 0.999 ? '' : `${String(nameOf(`alpha ${value}`, () => page.node.newExtGState('UG', this.alphaState(value))))} gs`);
    for (const run of this.runs(text, layout)) {
      const { style, font, items, t } = run;
      font.use(items.map(({ glyph }) => glyph));
      const strings = new StringBuilder(style.size, false, 0.2);
      for (const { glyph, s } of items) {
        strings.moveTo((s - items[0]!.s) / style.stretch);
        strings.add(glyph, glyph.width * style.size);
      }
      const fill = fillOperator(style.color);
      const heavy = style.heavy ? `${fill.replace('rg', 'RG').replace(/ g$/, ' G')} 2 Tr ${num(HEAVY_OUTLINE * style.size)} w` : '';
      const name = nameOf(font.key, () => page.node.newFontDictionary('UF', font.object(this.doc.context)));
      const matrix = [style.stretch, 0, style.slant, 1, items[0]!.s, t].map(num).join(' ');
      out.push(['q', alpha(opacity * style.opacity), 'BT', String(name), num(style.size), 'Tf', fill, heavy, matrix, 'Tm', ...strings.finish(), 'ET Q'].filter(Boolean).join(' '));
    }
    for (const { line, style, s0, s1, t } of decorationsOf(text, layout.placement)) {
      out.push(['q', alpha(opacity * style.opacity), fillOperator(line.color), [s0, t + line.offset - line.thickness / 2, s1 - s0, line.thickness].map(num).join(' '), 're f Q'].filter(Boolean).join(' '));
    }
    page.pushOperators(PDFOperator.of(`q ${out.join('\n')}\nQ` as Parameters<typeof PDFOperator.of>[0]));
  }

  /** Where the letters of a prepared text go, and how much room they need. */
  size(text: AddedText): AddedLayout {
    const width = (id: string, value: string): number | undefined => {
      const font = this.fonts.get(id);
      return font && this.typesetter.width(font, value);
    };
    return layoutAdded(text, {
      measure: (id, value) => width(id, value) ?? 0.5 * [...value].length,
      extent: (id) => this.fonts.get(id) ?? { ascent: 0.9, descent: -0.22 },
    });
  }

  /** Letters that follow each other and look the same. */
  private runs({ chars, styles }: AddedText, { placement }: AddedLayout): Run[] {
    const runs: Run[] = [];
    for (const line of placement.lines) {
      let run: Run | undefined;
      let last = -1;
      for (let i = line.from; i < line.to; i++) {
        const { text, style: index } = chars[i]!;
        const style = styles[index]!;
        const font = text === '\n' ? undefined : this.fonts.get(style.font);
        const found = font && this.typesetter.get(font, text);
        if (!(found?.font instanceof BundledFont)) continue;
        if (!run || last !== index || run.font !== found.font) runs.push((run = { style, font: found.font, t: line.t + style.rise, items: [] }));
        last = index;
        let s = placement.s[i]!;
        for (const glyph of found.glyphs) {
          run.items.push({ glyph, s });
          s += glyph.width * style.size * style.stretch;
        }
      }
    }
    return runs;
  }

  private alphaState(value: number): PDFRef {
    const dict = PDFDict.withContext(this.doc.context);
    dict.set(PDFName.of('Type'), PDFName.of('ExtGState'));
    dict.set(PDFName.of('ca'), PDFNumber.of(value));
    dict.set(PDFName.of('CA'), PDFNumber.of(value));
    return this.doc.context.register(dict);
  }
}
