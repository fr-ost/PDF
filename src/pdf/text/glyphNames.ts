/** Glyph names to text and back, following the Adobe Glyph List specification. */
import { GLYPH_LIST, ZAPF_DINGBATS_LIST } from './data/glyphList';

function unpack(list: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of list.split(';')) {
    const space = entry.indexOf(' ');
    if (space > 0) map.set(entry.slice(0, space), String.fromCodePoint(...entry.slice(space + 1).split('_').map((hex) => Number.parseInt(hex, 16))));
  }
  return map;
}

let glyphList: Map<string, string> | undefined;
let dingbatsList: Map<string, string> | undefined;

const names = (): Map<string, string> => (glyphList ??= unpack(GLYPH_LIST));
const dingbats = (): Map<string, string> => (dingbatsList ??= unpack(ZAPF_DINGBATS_LIST));

const LIGATURES: Record<string, string> = { ﬀ: 'ff', ﬁ: 'fi', ﬂ: 'fl', ﬃ: 'ffi', ﬄ: 'ffl', ﬅ: 'st', ﬆ: 'st' };

/** Replaces ligature characters by their letters, so that each letter can be edited. */
export function expandLigatures(text: string): string {
  return /[\ufb00-\ufb06]/.test(text) ? text.replace(/[\ufb00-\ufb06]/g, (c) => LIGATURES[c]!) : text;
}

const isScalar = (cp: number): boolean => cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff);

function componentToText(name: string, isDingbat: boolean): string | undefined {
  const listed = (isDingbat ? dingbats().get(name) : undefined) ?? names().get(name);
  if (listed !== undefined) return listed;
  if (/^uni(?:[0-9A-F]{4})+$/.test(name)) {
    const codes = name.slice(3).match(/.{4}/g)!.map((hex) => Number.parseInt(hex, 16));
    return codes.every(isScalar) ? String.fromCodePoint(...codes) : undefined;
  }
  if (/^u[0-9A-F]{4,6}$/.test(name)) {
    const code = Number.parseInt(name.slice(1), 16);
    return isScalar(code) ? String.fromCodePoint(code) : undefined;
  }
  return undefined;
}

/** The text a glyph name stands for, or undefined when the name says nothing. */
export function glyphNameToText(name: string, isDingbat = false): string | undefined {
  const base = name.includes('.') ? name.slice(0, name.indexOf('.')) : name;
  if (!base) return undefined;
  const whole = componentToText(base, isDingbat);
  if (whole !== undefined) return expandLigatures(whole);
  if (!base.includes('_')) return undefined;
  let text = '';
  for (const part of base.split('_')) {
    const piece = componentToText(part, isDingbat);
    if (piece === undefined) return undefined;
    text += piece;
  }
  return expandLigatures(text);
}
