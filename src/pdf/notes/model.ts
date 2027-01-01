/**
 * Comments, markings, drawings, stamps and links that other apps put above a
 * page, as the editor sees them. Everything is measured on the displayed page,
 * from its upper left corner. This module must not import pdf-lib, because the
 * editor uses it as well.
 */
import type { Area } from '../engines/annotations';
import type { Shape } from '../engines/layers';

export type NoteKind =
  | 'comment' | 'highlight' | 'underline' | 'squiggly' | 'strike' | 'insertion'
  | 'textBox' | 'drawing' | 'line' | 'rectangle' | 'ellipse' | 'polygon' | 'stamp'
  | 'redaction' | 'file' | 'media' | 'watermark' | 'link';

/** These belong to what is below them: to words, or to a picture. Everything else has a place of its own. */
export const BOUND: ReadonlySet<NoteKind> = new Set(['link', 'highlight', 'underline', 'squiggly', 'strike', 'redaction']);

export interface NoteReply {
  author?: string;
  text: string;
}

/** A note with everything that belongs to it: answers, windows, and other markings that are one with it. */
export interface NoteInfo {
  id: string;
  kind: NoteKind;
  box: Area;
  /** Where it can be clicked. What is between the lines of a drawing belongs to the page. */
  shape: Shape;
  /** What can be done with its place. Markings belong to the words that they mark. */
  grip: 'none' | 'move' | 'resize';
  /** The file has no drawing of it, and viewers show an icon of their own. */
  isIcon?: true;
  author?: string;
  text?: string;
  /** The text of a text box can be changed like that of the page: this is the block that has it, see `PageText`. */
  block?: string;
  replies?: NoteReply[];
  /** What a link opens: an address, or a page of the document. */
  url?: string;
  page?: number;
  /** The name of an attached file. */
  file?: string;
}

export interface NoteChange {
  id: string;
  deleted?: boolean;
  /** Where all of it is now. */
  area?: Area;
  /** The address that a link opens now. */
  url?: string;
}
