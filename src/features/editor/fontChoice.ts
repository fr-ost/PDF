/** Finds the font for bold and italic text, and for another typeface. */
import { bundledFace, faceId } from '../../pdf/text/bundled';
import type { PageFonts } from '../../pdf/text/metrics';
import type { FontInfo, StyleInfo } from '../../pdf/text/model';

export interface Family {
  name: string;
  faces: FontInfo[];
}

interface Face {
  bold: boolean;
  italic: boolean;
}

type FaceStyle = Pick<StyleInfo, 'font' | 'heavy' | 'slant'>;

/** Shift per unit of height that makes upright letters look italic. */
const SLANT = 0.2;
const isSlanted = (slant: number): boolean => slant > 0.05;

const nameKey = (family: string): string => family.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** Groups fonts by typeface. Fonts for vertical text cannot be used for anything else. */
export function familiesOf(fonts: readonly FontInfo[]): Family[] {
  const families = new Map<string, Family>();
  for (const font of fonts) {
    if (font.vertical) continue;
    const key = nameKey(font.family);
    const family = families.get(key);
    if (family) family.faces.push(font);
    else families.set(key, { name: font.family, faces: [font] });
  }
  return [...families.values()];
}

export const isBold = ({ font, heavy }: StyleInfo, fonts: PageFonts): boolean => !!heavy || !!fonts.book.get(font)?.bold;
export const isItalic = ({ font, slant }: StyleInfo, fonts: PageFonts): boolean => isSlanted(slant) || !!fonts.book.get(font)?.italic;

/** The font as it is, or drawn thicker and slanted to look as wanted. */
function drawnAs(font: FontInfo, { bold, italic }: Face): FaceStyle | undefined {
  if ((font.bold && !bold) || (font.italic && !italic)) return undefined;
  return { font: font.id, heavy: (bold && !font.bold) || undefined, slant: italic && !font.italic ? SLANT : 0 };
}

const isExact = (style: FaceStyle | undefined): boolean => !!style && !style.heavy && !style.slant;

/** The look of a text in bold or italic letters, or without them. `sample` is the text. */
export function withFace(style: StyleInfo, fonts: PageFonts, sample: string, change: Partial<Face>): FaceStyle {
  const { book } = fonts;
  const own = book.get(style.font);
  const face: Face = { bold: isBold(style, fonts), italic: isItalic(style, fonts), ...change };
  if (!own) return { font: style.font, heavy: face.bold || undefined, slant: face.italic ? SLANT : 0 };
  const substitute = bundledFace(own.substitute);
  const bundled = substitute && book.get(faceId(own.substitute.replace(/-[a-z]+$/, ''), face.bold, face.italic));
  const relatives = [own, ...fonts.onPage].filter((font) => nameKey(font.family) === nameKey(own.family) && canWrite(fonts, font, sample));
  const candidates = [
    ...relatives.map((font) => drawnAs(font, face)).filter(isExact),
    ...(own.isClose && bundled ? [drawnAs(bundled, face)] : []),
    drawnAs(own, face),
    ...(bundled ? [drawnAs(bundled, face)] : []),
  ];
  return candidates.find((candidate) => candidate !== undefined) ?? { font: style.font, heavy: style.heavy, slant: style.slant };
}

/** The look of a text in another typeface; bold letters stay bold and italic ones italic. */
export function withFamily(style: StyleInfo, fonts: PageFonts, sample: string, family: Family): FaceStyle {
  const face: Face = { bold: isBold(style, fonts), italic: isItalic(style, fonts) };
  const able = family.faces.filter((font) => canWrite(fonts, font, sample));
  const looks = [...able, ...family.faces].flatMap((font) => drawnAs(font, face) ?? []);
  return looks.find(isExact) ?? looks[0] ?? { font: family.faces[0]!.id, heavy: undefined, slant: 0 };
}

/** Why some letters of a text are in another font than the chosen one. */
export function standInNote({ book }: PageFonts, chosenId: string, usedId: string): string {
  const [chosen, used] = [book.get(chosenId)!, book.get(usedId)!];
  const reason = chosen.bundled ? `${chosen.family} doesn’t have all of these letters.` : `This PDF contains only the letters of ${chosen.family} that it needed so far.`;
  return `${reason} The missing ones are written in ${used.family}, ${used.bundled ? 'the closest font that comes with Unique PDF' : 'a font of this PDF'}.`;
}

const canWrite = ({ book }: PageFonts, font: FontInfo, sample: string): boolean => [...new Set(sample)].every((letter) => !letter.trim() || book.width(font, letter) !== undefined);
