/** What changed and added text have in common: finding a font for every letter and writing strings. */
import { bundledFace, fontChain, type Typeface } from './bundled';
import type { WritableFont } from './bundledFonts';
import type { EncodedGlyph } from './pdfFont';
import { num, stringOperand, textString } from './units';

/** The operator that sets a colour (#rrggbb) for letters and areas. */
export function fillOperator(css: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => num(Math.round((Number.parseInt(css.slice(i, i + 2), 16) / 255) * 10_000) / 10_000)) as [string, string, string];
  return r === g && g === b ? `${r} g` : `${r} ${g} ${b} rg`;
}

/** Finds a font for every letter: the one of its style, or the most similar one that has it. */
export class Typesetter {
  private readonly found = new Map<string, { font: WritableFont; glyphs: EncodedGlyph[] } | undefined>();
  private readonly chains = new Map<string, string[]>();

  constructor(
    private readonly open: (id: string) => Promise<WritableFont | undefined>,
    private readonly onPage: readonly Typeface[],
  ) {}

  async prepare(font: WritableFont, text: string): Promise<void> {
    const key = `${font.key}|${text}`;
    if (this.found.has(key)) return;
    const glyphs = font.encode(text);
    this.found.set(key, glyphs ? { font, glyphs } : await this.search(font, text));
  }

  private async search(font: WritableFont, text: string): Promise<{ font: WritableFont; glyphs: EncodedGlyph[] } | undefined> {
    let chain = this.chains.get(font.key);
    if (!chain) {
      const face = bundledFace(font.key) ?? this.onPage.find((other) => other.id === font.key);
      this.chains.set(font.key, (chain = face ? fontChain(face, this.onPage) : []));
    }
    for (const id of chain) {
      const other = await this.open(id);
      const glyphs = other && other.vertical === font.vertical ? other.encode(text) : undefined;
      if (glyphs) return { font: other!, glyphs };
    }
    return undefined;
  }

  get(font: WritableFont, text: string): { font: WritableFont; glyphs: EncodedGlyph[] } | undefined {
    return this.found.get(`${font.key}|${text}`);
  }

  width(font: WritableFont, text: string): number | undefined {
    return this.get(font, text)?.glyphs.reduce((sum, glyph) => sum + glyph.width, 0);
  }
}

/** Writes TJ operators: strings with movements between them. */
export class StringBuilder {
  private readonly out: string[] = [];
  private parts: string[] = [];
  private codes: { code: number; length: number }[] = [];
  private position = 0;

  constructor(
    /** Movement of one thousand units. */
    private readonly unit: number,
    private readonly isSimple: boolean,
    /** Smallest movement that is written, in thousandths. */
    private readonly tolerance: number,
  ) {}

  startAt(position: number): void {
    this.position = position;
  }

  moveTo(position: number): void {
    const distance = this.unit === 0 ? 0 : ((this.position - position) * 1000) / this.unit;
    if (Math.abs(distance) <= this.tolerance) return;
    this.closeString();
    this.parts.push(num(Math.round(distance * 1000) / 1000));
    this.position = position;
  }

  add(glyph: { code: number; length: number }, advance: number, reads?: string): void {
    if (reads !== undefined) {
      this.closeOperator();
      this.out.push(`/Span <</ActualText ${textString(reads)}>> BDC ${stringOperand([glyph], this.isSimple)} Tj EMC`);
    } else this.codes.push(glyph);
    this.position += advance;
  }

  private closeString(): void {
    if (this.codes.length) this.parts.push(stringOperand(this.codes, this.isSimple));
    this.codes = [];
  }

  private closeOperator(): void {
    this.closeString();
    if (this.parts.length) this.out.push(`[${this.parts.join(' ')}] TJ`);
    this.parts = [];
  }

  finish(): string[] {
    this.closeOperator();
    return this.out.splice(0);
  }
}
