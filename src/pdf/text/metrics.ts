/**
 * Fonts as the page knows them: which letters they can write and how wide those
 * are. The page lays text out with these numbers and the engine with the fonts
 * themselves, so both must take every letter from the same font.
 */
import { fontChain } from './bundled';
import type { FontInfo } from './model';
import type { Measure } from './reflow';

/** Longest text that fonts have a single glyph for, such as "ffi". */
const LONGEST_LIGATURE = 4;

export class FontBook {
  private readonly fonts = new Map<string, FontInfo>();
  private readonly longest = new Map<string, number>();

  add(fonts: Iterable<FontInfo>): void {
    for (const font of fonts) {
      this.fonts.set(font.id, font);
      let longest = 1;
      for (const text of font.widths.keys()) if (text.length > longest && text.length <= LONGEST_LIGATURE) longest = text.length;
      this.longest.set(font.id, longest);
    }
  }

  get(id: string): FontInfo | undefined {
    return this.fonts.get(id);
  }

  /** The fonts for text on a page, given those that the page uses itself. */
  page(ids: readonly string[]): PageFonts {
    return new PageFonts(this, ids);
  }

  /** Width of a text in ems, or undefined when the font lacks a part of it. */
  width(font: FontInfo, text: string): number | undefined {
    const whole = font.widths.get(text);
    if (whole !== undefined) return whole;
    const longest = this.longest.get(font.id) ?? 1;
    const rest = font.bundled ? text.normalize('NFC') : text;
    let width = 0;
    for (let p = 0; p < rest.length; ) {
      const single = String.fromCodePoint(rest.codePointAt(p)!).length;
      let size = Math.max(single, font.bundled ? 1 : Math.min(longest, rest.length - p));
      while (size > single && !font.widths.has(rest.slice(p, p + size))) size--;
      const own = font.widths.get(rest.slice(p, p + size));
      if (own === undefined) return undefined;
      width += own;
      p += size;
    }
    return width;
  }
}

export class PageFonts {
  readonly onPage: readonly FontInfo[];
  private readonly chains = new Map<string, FontInfo[]>();

  constructor(
    readonly book: FontBook,
    ids: readonly string[],
  ) {
    this.onPage = ids.flatMap((id) => book.get(id) ?? []);
  }

  /** Where letters of a font come from, best match first. */
  chain(id: string): FontInfo[] {
    let chain = this.chains.get(id);
    if (!chain) {
      const font = this.book.get(id);
      const ids = font ? fontChain(font, this.onPage) : [];
      chain = ids.flatMap((other) => this.book.get(other) ?? []).filter((other) => !!other.vertical === !!font!.vertical);
      // Bundled fonts may still be on their way.
      if (chain.length === ids.length) this.chains.set(id, chain);
    }
    return chain;
  }

  /** The font that writes a text in the given font: that one, or the most similar one that has all of it. */
  writer(id: string, text: string): FontInfo | undefined {
    return this.chain(id).find((font) => this.book.width(font, text) !== undefined);
  }

  readonly measure: Measure = (id, text) => {
    for (const font of this.chain(id)) {
      const width = this.book.width(font, text);
      if (width !== undefined) return width;
    }
    return 0.5 * [...text].length;
  };
}
