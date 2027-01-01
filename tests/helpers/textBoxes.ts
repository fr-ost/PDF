/** Text boxes (FreeText annotations) the way other apps write them. */
import { PDFHexString, PDFString, type PDFContext, type PDFRef } from '@cantoo/pdf-lib';
import type { BlockInfo, PageText } from '@/pdf/text/model';
import type { Entries, NoteTools } from './notes';
import { helvetica } from './rawPdf';
import { textWidth } from './typeset';

export const COLOR = '#336699';
const PAINT = '0.2 0.4 0.6 rg';
/** Distance between the lines of Helvetica, in ems. */
export const LEADING = 1.15;

const quoted = (text: string): string => `(${text.replace(/[\\()]/g, '\\$&')})`;
const widthOf = (text: string, size: number): number => Number(textWidth(text, size).toFixed(3));

function drawing(context: PDFContext, content: string, BBox: number[], more: Entries = {}): PDFRef {
  return context.register(context.flateStream(content, { Type: 'XObject', Subtype: 'Form', BBox, Resources: { Font: { Helv: helvetica(context) } }, ...more } as never));
}

interface BoxText {
  /** The lines as they are drawn. */
  lines: string[];
  /** What someone typed. */
  text?: string;
  size?: number;
  more?: Entries;
}

/** Acrobat draws every word on its own, in the coordinates of the page, and cuts off what does not fit. */
export function acrobatBox({ context, note }: NoteTools, rect: [number, number, number, number], { lines, text = lines.join('\r'), size = 12, border = 0, more }: BoxText & { border?: number }): PDFRef {
  const [x0, y0, x1, y1] = rect;
  const inner = [x0 + 2 * border, y0 + 2 * border, x1 - x0 - 4 * border, y1 - y0 - 4 * border];
  const frame = border ? `1 1 0.8 rg 0.9 0.1 0.2 RG ${border} w ${x0 + border / 2} ${y0 + border / 2} ${x1 - x0 - border} ${y1 - y0 - border} re B` : `0 w ${x0} ${y0} ${x1 - x0} ${y1 - y0} re n`;
  const words: string[] = [];
  let [dx, dy] = [inner[0]!, y1 - 2 * border - 0.93 * size];
  for (const line of lines) {
    let along = 0;
    for (const word of line.match(/\S*\s*/g)!.filter(Boolean)) {
      words.push(`${dx.toFixed(3)} ${dy.toFixed(3)} Td ${quoted(word)} Tj`);
      [dx, dy] = [widthOf(word, size), 0];
      along += dx;
    }
    [dx, dy] = [dx - along, dy - LEADING * size];
  }
  const content = `${frame} q 1 0 0 1 0 0 cm ${inner.join(' ')} re W n 0 g 1 w BT /Helv ${size} Tf ${PAINT} ${words.join(' ')} ET Q`;
  return note('FreeText', rect, {
    AP: { N: drawing(context, content, rect, { Matrix: [1, 0, 0, 1, -x0, -y0] }) },
    Contents: PDFHexString.fromText(text),
    DA: PDFString.of(`0.9 0.1 0.2 rg /Helv ${size} Tf`),
    DS: PDFString.of(`font: Helvetica,sans-serif ${size.toFixed(1)}pt; text-align:left; color:${COLOR} `),
    RC: PDFString.of(`<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml"><p>${text}</p></body>`),
    ...(!border && { IT: 'FreeTextTypewriter' }),
    ...more,
  });
}

/** Firefox draws line by line, in coordinates of the box, which is as large as its text. */
export function firefoxBox({ context, note }: NoteTools, [x, y]: [number, number], { lines, text = lines.join('\n'), size = 18, more }: BoxText): PDFRef {
  const leading = 1.35 * size;
  const [w, h] = [Math.max(...lines.map((line) => widthOf(line, size))), leading * lines.length + 0.35 * size];
  const content = `q\n0 0 ${w} ${h} re W n\nBT\n1 0 0 1 0 ${h} Tm 0 Tc ${PAINT}\n/Helv ${size} Tf\n${lines.map((line) => `0 -${leading} Td ${quoted(line)} Tj`).join('\n')}\nET\nQ`;
  return note('FreeText', [x, y - h, x + w, y], {
    AP: { N: drawing(context, content, [0, 0, w, h]) },
    Contents: PDFHexString.fromText(text), DA: PDFString.of(`/Helv ${size} Tf ${PAINT}`), Border: [0, 0, 0], Rotate: 0, ...more,
  });
}

/** What a page says about the texts of its boxes, from bottom to top. */
export const boxesOf = ({ blocks, notes }: PageText): BlockInfo[] => notes.flatMap((note) => blocks.filter(({ id }) => id === note.block));

export const typed = ({ chars }: { chars: readonly { text: string }[] }): string => chars.map(({ text }) => text).join('');
