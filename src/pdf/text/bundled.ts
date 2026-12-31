/**
 * The fonts that come with Unique PDF. They write letters that a document's own
 * fonts do not contain, and text that gets another typeface. Used by the page
 * (to show them) and by the worker (to embed them).
 */
export interface BundledFace {
  id: string;
  /** Below fonts/ in the extension. */
  file: string;
  family: string;
  /** The well-known typeface that has the same letter widths. */
  like: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

const FAMILIES = [
  { id: 'arimo', family: 'Arimo', like: 'Arial', serif: false, mono: false, matches: /^(arial|helvetica|liberation ?sans|arimo|nimbus ?san)/i },
  { id: 'tinos', family: 'Tinos', like: 'Times New Roman', serif: true, mono: false, matches: /^(times|liberation ?serif|tinos|nimbus ?rom)/i },
  { id: 'cousine', family: 'Cousine', like: 'Courier New', serif: false, mono: true, matches: /^(courier|liberation ?mono|cousine|nimbus ?mon)/i },
  { id: 'unique-sans', family: 'Unique Sans', like: 'Calibri', serif: false, mono: false, matches: /^(calibri|carlito)/i },
  { id: 'caladea', family: 'Caladea', like: 'Cambria', serif: true, mono: false, matches: /^(cambria|caladea)/i },
] as const;

/** Relatives with the same name but other proportions. */
const OTHER_WIDTHS = /narrow|condensed|\bcond\b|extended|black|heavy|neue|rounded|light|thin|math/i;

export const faceId = (family: string, bold: boolean, italic: boolean): string => `${family}-${bold ? (italic ? 'bolditalic' : 'bold') : italic ? 'italic' : 'regular'}`;

export const BUNDLED_FACES: readonly BundledFace[] = FAMILIES.flatMap(({ id, family, like, serif, mono }) =>
  [false, true].flatMap((bold) => [false, true].map((italic) => ({ id: faceId(id, bold, italic), file: `${faceId(id, bold, italic)}.ttf`, family, like, bold, italic, serif, mono }))),
);

const byId = new Map(BUNDLED_FACES.map((face) => [face.id, face]));
export const bundledFace = (id: string): BundledFace | undefined => byId.get(id);

/** What fonts can be compared by. */
export interface Typeface {
  /** `id` of a bundled face or key of a font in the document. */
  id: string;
  family: string;
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

/** The bundled face that looks most like a font, and whether letters of both can stand next to each other unnoticed. */
export function substituteFor(font: Omit<Typeface, 'id'>): { id: string; isClose: boolean } {
  const known = FAMILIES.find((family) => family.matches.test(font.family));
  const family = known ?? FAMILIES.find((f) => (font.mono ? f.mono : font.serif ? f.serif : !f.serif && !f.mono))!;
  return { id: faceId(family.id, font.bold, font.italic), isClose: known !== undefined && !OTHER_WIDTHS.test(font.family) };
}

/**
 * Where to look for a letter, best match first: the font itself, the same
 * typeface elsewhere on the page (files often hold several parts of a font),
 * the bundled fonts, and last anything on the page that has it.
 */
export function fontChain(font: Typeface, onPage: readonly Typeface[]): string[] {
  const name = (family: string): string => family.toLowerCase().replace(/[^a-z0-9]/g, '');
  const [same, others] = [[] as string[], [] as string[]];
  for (const other of onPage) {
    const isSame = name(other.family) === name(font.family) && other.bold === font.bold && other.italic === font.italic;
    (isSame ? same : others).push(other.id);
  }
  const bundled = [font.serif && !font.mono ? 'tinos' : 'arimo', 'tinos', 'arimo'].map((family) => faceId(family, font.bold, font.italic));
  return [...new Set([font.id, ...same, substituteFor(font).id, ...bundled, ...others])];
}
