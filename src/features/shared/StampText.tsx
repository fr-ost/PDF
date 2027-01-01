import { useMemo } from 'react';
import { unwritable } from '../../pdf/stampText';
import { cssFont, measureTextWidth } from '../../utils/measureText';
import { drawLetters, type DrawnLetters, type LetterStyle } from '../../utils/letterPicture';

export type StampLook = LetterStyle & { size: number };

/** A text as it gets into the file: itself, or a picture if it has letters that none of the included fonts has. */
export function useStampPart(text: string, { font, bold, italic, color, size }: StampLook): string | DrawnLetters {
  return useMemo(() => (unwritable(text).length > 0 ? drawLetters(text, { font, bold, italic, color }, size) : text), [text, font, bold, italic, color, size]);
}

export const isDrawn = (part: string | DrawnLetters): part is DrawnLetters => typeof part !== 'string';

const widthOf = (part: string | DrawnLetters, { font, bold, italic, size }: StampLook): number => (isDrawn(part) ? part.advance * size : measureTextWidth(part, font, size, bold, italic));

/** Pieces of text next to each other become one. */
const joined = (parts: readonly (string | DrawnLetters)[]): (string | DrawnLetters)[] =>
  parts.reduce<(string | DrawnLetters)[]>((out, part) => {
    const last = out.at(-1);
    return typeof part === 'string' && typeof last === 'string' ? [...out.slice(0, -1), last + part] : [...out, part];
  }, []);

export const stampWidth = (parts: readonly (string | DrawnLetters)[], look: StampLook): number => joined(parts).reduce((sum, part) => sum + widthOf(part, look), 0);

/** Shows in an SVG of a page what a watermark or a page number will look like. `x` and `y` are where its baseline starts. */
export function StampText({ parts, look, x, y, rotation = 0, opacity }: { parts: readonly (string | DrawnLetters)[]; look: StampLook; x: number; y: number; rotation?: number; opacity?: number }) {
  const { font, bold, italic, color, size } = look;
  let start = x;
  return (
    <g transform={rotation ? `rotate(${-rotation} ${x} ${y})` : undefined} opacity={opacity}>
      {joined(parts).map((part, i) => {
        const at = start;
        start += widthOf(part, look);
        return isDrawn(part) ? (
          <image key={i} href={part.url} x={at + part.left * size} y={y - (part.height - part.depth) * size} width={part.width * size} height={part.height * size} />
        ) : (
          <text key={i} x={at} y={y} fill={color} style={{ fontFamily: cssFont(font), fontSize: size, fontWeight: bold ? 700 : 400, fontStyle: italic ? 'italic' : 'normal', whiteSpace: 'pre' }}>
            {part}
          </text>
        );
      })}
    </g>
  );
}

/** Says that a text becomes a picture, and why. */
export function PictureNote({ parts }: { parts: readonly (string | DrawnLetters)[] }) {
  if (!parts.some(isDrawn)) return null;
  return (
    <p className="text-[12.5px] leading-snug text-fg-subtle" role="status">
      The included fonts don’t have all of these letters. They are drawn with the fonts of this computer and added as a picture, so they can’t be searched or copied.
    </p>
  );
}
