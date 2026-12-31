/** Draws a text letter by letter, exactly where and how PDF.js will draw it in the changed page. */
import { multiplyMatrix, type Matrix } from '../../pdf/matrix';
import { HEAVY_OUTLINE } from '../../pdf/text/model';
import type { LiveFont, LiveFonts } from './liveFonts';
import { decorationsOf, runsOf, type ShownText } from './shownText';

type Fonts = Pick<LiveFonts, 'get'>;

/** Smallest and largest size that PDF.js asks the browser for. The rest is done by scaling. */
const [SMALLEST, LARGEST] = [16, 100];

/** Whether the browser can draw all letters of a text. */
export const isDrawable = (shown: ShownText, fonts: Fonts): boolean => runsOf(shown).every(({ font }) => font !== undefined && fonts.get(font) !== undefined);

const charactersOf = ({ glyphs }: LiveFont, text: string): string => glyphs.get(text) ?? [...text].map((letter) => glyphs.get(letter) ?? letter).join('');

/** `toCanvas` leads from points of the displayed page to pixels. */
export function drawText(context: CanvasRenderingContext2D, shown: ShownText, toCanvas: Matrix, fonts: Fonts): void {
  const place = multiplyMatrix(shown.matrix, toCanvas);
  context.save();
  context.textBaseline = 'alphabetic';
  for (const { style, font: id, t, letters } of runsOf(shown)) {
    const font = id === undefined ? undefined : fonts.get(id);
    if (!font) continue;
    const { size, stretch, slant, color, opacity, heavy } = style;
    const px = Math.min(LARGEST, Math.max(SMALLEST, size));
    const k = size / px;
    context.font = font.css(px);
    context.fillStyle = context.strokeStyle = color;
    context.globalAlpha = opacity;
    context.lineWidth = HEAVY_OUTLINE * px;
    const book = shown.fonts.book;
    for (const { text, s } of letters) {
      const characters = charactersOf(font, text);
      // Letters of a stand-in are squeezed to the width that the document wants, or stand in its middle.
      let [squeeze, shift] = [1, 0];
      const width = font.isStandIn ? (book.width(book.get(id!)!, text) ?? 0) * px : 0;
      if (width > 0) {
        const own = context.measureText(characters).width;
        if (own > width) squeeze = width / own;
        else shift = (width - own) / 2;
      }
      context.setTransform(...multiplyMatrix([stretch * squeeze * k, 0, -slant * k, -k, s, t], place));
      context.fillText(characters, shift, 0);
      if (heavy) context.strokeText(characters, shift, 0);
    }
  }
  context.setTransform(...place);
  for (const { line, style, s0, s1, t } of decorationsOf(shown)) {
    context.fillStyle = line.color;
    context.globalAlpha = style.opacity;
    context.fillRect(s0, t + line.offset - line.thickness / 2, s1 - s0, line.thickness);
  }
  context.restore();
}
