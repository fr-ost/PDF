/** Prints watermarks and page numbers onto pages (see stampText). */
import {
  PDFHexString,
  beginText,
  degrees,
  drawImage,
  endText,
  popGraphicsState,
  pushGraphicsState,
  setFillingColor,
  setFontAndSize,
  setTextMatrix,
  showText,
  type PDFDocument,
  type PDFImage,
  type PDFPage,
  type RGB,
} from '@cantoo/pdf-lib';
import { printable, type LetterPicture } from '../stampText';
import { faceId } from '../text/bundled';
import { BundledFonts } from '../text/bundledFonts';
import type { EngineFiles } from '../text/session';
import { isWinAnsiChar, type FontFamily } from '../winAnsi';
import { FontCache, widthOf } from './drawing';
import { embedImage } from './embedImage';

export interface Look {
  font: FontFamily;
  bold: boolean;
  italic: boolean;
  size: number;
  color: RGB;
  /** Counter-clockwise, in degrees. */
  rotation: number;
}

export interface Stamp {
  width: number;
  /** Prints it at several places of a page: where its baseline starts. */
  print: (page: PDFPage, places: readonly (readonly [x: number, y: number])[]) => void;
}

interface Part {
  width: number;
  /** Names what it needs in the resources of a page, and returns what draws it there. */
  on: (page: PDFPage) => (x: number, y: number) => void;
}

const FAMILIES: Record<FontFamily, string> = { Helvetica: 'arimo', Times: 'tinos', Courier: 'cousine' };

/** Makes stamps of one look for one document. */
export class StampPress {
  private readonly standard: FontCache;
  private readonly bundled: BundledFonts;
  private readonly pictures = new Map<LetterPicture, Promise<PDFImage>>();
  private readonly cos: number;
  private readonly sin: number;

  constructor(
    private readonly doc: PDFDocument,
    { loadFontFile }: Pick<EngineFiles, 'loadFontFile'>,
    private readonly look: Look,
  ) {
    this.standard = new FontCache(doc);
    this.bundled = new BundledFonts(loadFontFile);
    const angle = (look.rotation * Math.PI) / 180;
    this.cos = Math.cos(angle);
    this.sin = Math.sin(angle);
  }

  /** A line of text. Its parts follow each other. */
  async stamp(line: readonly (string | LetterPicture)[]): Promise<Stamp> {
    const parts: Part[] = [];
    let text = '';
    for (const piece of [...line, undefined]) {
      if (typeof piece === 'string') {
        text += printable(piece);
        continue;
      }
      if (text) parts.push(await this.letters(text));
      text = '';
      if (piece) parts.push(await this.picture(piece));
    }
    return {
      width: parts.reduce((sum, { width }) => sum + width, 0),
      print: (page, places) => {
        let start = 0;
        for (const { width, on } of parts) {
          const draw = on(page);
          for (const [x, y] of places) draw(x + start * this.cos, y + start * this.sin);
          start += width;
        }
      },
    };
  }

  private async letters(text: string): Promise<Part> {
    const { font: family, bold, italic, size, color, rotation } = this.look;
    if ([...text].every(isWinAnsiChar)) {
      const font = await this.standard.get(family, bold, italic);
      return {
        width: widthOf(font, text) * size,
        on: (page) => {
          page.setFont(font);
          return (x, y) => page.drawText(text, { x, y, size, color, rotate: degrees(rotation) });
        },
      };
    }
    const font = (await this.bundled.get(faceId(FAMILIES[family], bold, italic)))!;
    const glyphs = [...text].flatMap((char) => font.encode(char) ?? font.encode('?')!);
    const codes = PDFHexString.of(glyphs.map(({ code }) => code.toString(16).padStart(4, '0')).join(''));
    return {
      width: glyphs.reduce((sum, { width }) => sum + width, 0) * size,
      on: (page) => {
        font.use(glyphs);
        const name = page.node.newFontDictionary('UF', font.object(this.doc.context));
        return (x, y) =>
          page.pushOperators(
            pushGraphicsState(),
            beginText(),
            setFillingColor(color),
            setFontAndSize(name, size),
            setTextMatrix(this.cos, this.sin, -this.sin, this.cos, x, y),
            showText(codes),
            endText(),
            popGraphicsState(),
          );
      },
    };
  }

  private async picture(picture: LetterPicture): Promise<Part> {
    const { size, rotation } = this.look;
    let embedded = this.pictures.get(picture);
    if (!embedded) this.pictures.set(picture, (embedded = embedImage(this.doc, 'png', picture.bytes)));
    const image = await embedded;
    const [left, down] = [picture.left * size, picture.depth * size];
    const box = { width: picture.width * size, height: picture.height * size, rotate: degrees(rotation), xSkew: degrees(0), ySkew: degrees(0) };
    return {
      width: picture.advance * size,
      on: (page) => {
        const name = page.node.newXObject('Image', image.ref);
        return (x, y) => page.pushOperators(...drawImage(name, { ...box, x: x + left * this.cos + down * this.sin, y: y + left * this.sin - down * this.cos }));
      },
    };
  }

  /** Writes the fonts into the document. Call once, after all pages. */
  finish(): void {
    this.bundled.finish(this.doc);
  }
}
