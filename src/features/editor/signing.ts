/** Signatures: where they go and how large they are. */
import type { Area, SignatureObject } from '../../pdf/engines/annotations';
import type { SignaturePlace } from '../../pdf/forms/model';
import { newId } from './objects';

export interface CapturedSignature {
  /** Flat lists of x,y pairs from 0 to 1. */
  strokes: number[][];
  /** Width / height. */
  aspect: number;
  color: string;
}

/** Width of the pen, compared with the height of the signature. */
const PEN = 0.035;

/** The largest area with the given proportions inside another one. */
export function fitInto({ x, y, w, h }: Area, aspect: number): Area {
  const width = Math.min(w, h * aspect);
  const height = width / aspect;
  return { x: x + (w - width) / 2, y: y + (h - height) / 2, w: width, h: height };
}

/** Room for a signature in a place of a form, with a little distance from its edges. */
function roomIn({ area: { x, y, w, h } }: SignaturePlace): Area {
  const edge = Math.min(4, 0.08 * h, 0.08 * w);
  return { x: x + edge, y: y + edge, w: w - 2 * edge, h: h - 2 * edge };
}

export const signatureIn = (page: number, area: Area, { strokes, color }: CapturedSignature): SignatureObject => ({ id: newId(), page, type: 'signature', strokes, color, strokeRatio: PEN, opacity: 1, ...area });

export const signatureAt = (place: SignaturePlace, drawn: CapturedSignature): SignatureObject => signatureIn(place.page, fitInto(roomIn(place), drawn.aspect), drawn);

/** Another signature instead of one that is already there. In a place of the form it fills that, elsewhere it keeps its size. */
export function redrawn(old: SignatureObject, drawn: CapturedSignature, place: SignaturePlace | undefined): SignatureObject {
  const { x, y, w, h } = old;
  const width = Math.sqrt(w * h * drawn.aspect);
  const height = width / drawn.aspect;
  const area = place ? fitInto(roomIn(place), drawn.aspect) : { x: x + (w - width) / 2, y: y + (h - height) / 2, w: width, h: height };
  return { ...old, ...area, strokes: drawn.strokes, color: drawn.color };
}
