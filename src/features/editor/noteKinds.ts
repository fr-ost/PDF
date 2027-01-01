/** What the editor calls the notes of other apps, and the icons that it gives them. */
import { Circle, Droplets, Film, Highlighter, Link, MessageSquareText, Minus, Paperclip, Pencil, Pentagon, Square, SquareDashed, Stamp, Strikethrough, TextCursor, Type, Underline, type LucideIcon } from 'lucide-react';
import type { NoteInfo, NoteKind } from '../../pdf/notes/model';

export const NOTE_KINDS: Readonly<Record<NoteKind, { name: string; icon: LucideIcon }>> = {
  comment: { name: 'Comment', icon: MessageSquareText },
  highlight: { name: 'Highlight', icon: Highlighter },
  underline: { name: 'Underline', icon: Underline },
  squiggly: { name: 'Wavy underline', icon: Underline },
  strike: { name: 'Strikethrough', icon: Strikethrough },
  insertion: { name: 'Insertion mark', icon: TextCursor },
  textBox: { name: 'Text box', icon: Type },
  drawing: { name: 'Drawing', icon: Pencil },
  line: { name: 'Line', icon: Minus },
  rectangle: { name: 'Rectangle', icon: Square },
  ellipse: { name: 'Ellipse', icon: Circle },
  polygon: { name: 'Polygon', icon: Pentagon },
  stamp: { name: 'Stamp', icon: Stamp },
  redaction: { name: 'Redaction mark', icon: SquareDashed },
  file: { name: 'Attached file', icon: Paperclip },
  media: { name: 'Media', icon: Film },
  watermark: { name: 'Watermark', icon: Droplets },
  link: { name: 'Link', icon: Link },
};

/** What a note says, or where it leads, in a few words. */
export function gistOf({ author, text, file, url, page }: NoteInfo): string | undefined {
  if (url) return url;
  if (page !== undefined) return `Page ${page + 1}`;
  return [author, file ?? text].filter(Boolean).join(': ') || undefined;
}
