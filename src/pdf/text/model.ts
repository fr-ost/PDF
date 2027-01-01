/**
 * What the editor on the page and the engine in the worker tell each other
 * about text. Plain data without any PDF library, so both sides can use it.
 *
 * Positions are in points along the line (`s`) and at right angles to it (`t`),
 * see `Frame` in lines.ts. For upright text that is x and y of the page.
 */
import type { Box } from '../engines/geometry';
import type { Answers, FieldWidget } from '../forms/model';
import type { Matrix } from '../matrix';
import type { NoteChange, NoteInfo } from '../notes/model';

export type Align = 'left' | 'center' | 'right' | 'justify';
/** How a line ends: it wrapped at a space, it wrapped inside a word, or it ends there on purpose. */
export type LineEnd = 'wrap' | 'hyphen' | 'break';

export interface DecorationInfo {
  /** Middle of the line, measured from the baseline (up is positive), and its thickness. */
  offset: number;
  thickness: number;
  color: string;
}

/** Thickness of the outline that makes letters bold, in ems. */
export const HEAVY_OUTLINE = 0.03;

export interface StyleInfo {
  /** Identifier of a font, see FontInfo. */
  font: string;
  /** Points, as they appear on the page. */
  size: number;
  /** #rrggbb */
  color: string;
  opacity: number;
  /** Height of these letters' baseline above that of the line. */
  rise: number;
  /** Extra space after every letter. */
  spacing: number;
  /** Width of the letters relative to the font's own design. */
  stretch: number;
  /** Horizontal shift per unit of height, for slanted upright fonts. */
  slant: number;
  /** Bold without a bold font: the letters are drawn thicker. */
  heavy?: boolean;
  underline?: DecorationInfo;
  strike?: DecorationInfo;
  /** New styles only: the block's own style that this one was made from. It decides everything that is not listed here. */
  base?: number;
}

export interface CharInfo {
  /** Usually one letter, several for a ligature, U+FFFD when the file does not say. */
  text: string;
  s: number;
  width: number;
  /** Index into the block's styles. */
  style: number;
  /** What no glyph draws: a gap within the line, and the end of a line that wrapped or that someone ended. */
  kind?: 'gap' | 'wrap' | 'break';
}

export interface LineInfo {
  t: number;
  /** Extent of the visible text. */
  s0: number;
  s1: number;
  /** The line's characters: from, up to but not including `to`. */
  from: number;
  to: number;
  end: LineEnd;
}

export interface BlockInfo {
  id: string;
  /** Direction of the lines on the page. */
  cos: number;
  sin: number;
  align: Align;
  /** The column: new lines start at `left` and wrap at `right`. */
  left: number;
  right: number;
  /** Lines without a known column: they can grow as far as the page allows. */
  open: boolean;
  /** The part of its text box that is there for text, on the page. The box grows with the text, and all lines begin at its edge. */
  box?: Box;
  leading: number;
  lines: LineInfo[];
  chars: CharInfo[];
  styles: StyleInfo[];
  /** Usual width of a space, in ems. */
  space: number;
  /** Whether the text can be typed into, or only be moved, restyled and deleted. */
  editable: boolean;
}

export interface FontInfo {
  id: string;
  /** Name to show, for example "Times New Roman". */
  family: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
  ascent: number;
  descent: number;
  /** Every character that can be written with the font, and its width in ems. */
  widths: Map<string, number>;
  /** The font that comes with Unique PDF and looks most like this one. */
  substitute: string;
  /** The substitute has the same proportions, so single letters can be mixed in. */
  isClose: boolean;
  /** Comes with Unique PDF instead of the document. */
  bundled?: boolean;
  /** For lines that run from top to bottom. */
  vertical?: boolean;
}

/** A character of edited text. */
export interface EditedChar {
  text: string;
  /** Index into the edited styles. */
  style: number;
  /** The original character that this one still is. */
  from?: number;
}

/** The new state of a block. Undefined parts stay as they were. */
export interface BlockEdit {
  chars: EditedChar[];
  /** The block's own styles, followed by new ones. */
  styles: StyleInfo[];
  align?: Align;
  /** New column. */
  left?: number;
  right?: number;
}

/** Text that was not in the document before. All of its fonts are bundled ones. */
export interface AddedText {
  chars: EditedChar[];
  styles: StyleInfo[];
  align: Align;
  /** Lines wrap here. Without it, they only end where someone pressed Enter. */
  width?: number;
}

export interface BlockChange {
  id: string;
  edit?: BlockEdit;
  /** Moves the block, in points of the page. */
  dx?: number;
  dy?: number;
  deleted?: boolean;
  /** Someone else draws it. Here it is left out, but its links and markings are where they belong. */
  isLifted?: boolean;
}

/** A picture that is already on the page. */
export interface ImageInfo {
  id: string;
  /** Maps the unit square to the picture's place on the page. */
  matrix: Matrix;
  /** The part of the page where it can be seen; smaller than the picture when it is cropped. */
  box: [number, number, number, number];
  /** Size in pixels. */
  width: number;
  height: number;
  opacity: number;
}

export interface ImageChange {
  id: string;
  /** New place of the unit square. What crops the picture moves and grows along. */
  matrix?: Matrix;
  /** Another picture instead, and where its unit square goes inside the original one. */
  replacement?: { picture: string; fit: Matrix };
  opacity?: number;
  deleted?: boolean;
  /** Someone else draws it, see `BlockChange`. */
  isLifted?: boolean;
}

export interface PageChanges {
  blocks?: BlockChange[];
  images?: ImageChange[];
  /** New answers to the form fields of the page. */
  fields?: Answers;
  notes?: NoteChange[];
}

/** A picture file to put on a page. */
export interface PictureFile {
  kind: 'png' | 'jpeg';
  bytes: Uint8Array;
}

/** Everything on a page that can be changed. */
export interface PageText {
  /** The visible part of the page, in its own coordinates. */
  box: [number, number, number, number];
  blocks: BlockInfo[];
  images: ImageInfo[];
  /** What can be filled in. */
  fields: FieldWidget[];
  /** Comments, markings, drawings and links, from bottom to top. */
  notes: NoteInfo[];
  /** Fonts of the page in the order they appear. */
  fonts: string[];
  /** What is needed to lay out text of this page and was not sent before. */
  newFonts: FontInfo[];
  /** The page is a photo or scan of a page, so its text cannot be typed into. */
  isScan: boolean;
}
