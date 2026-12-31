/** The document's own pictures on the displayed page: where they are, moving, resizing and replacing them. */
import { applyMatrix, invertMatrix, multiplyMatrix, type Matrix } from '../../pdf/matrix';
import type { ImageInfo } from '../../pdf/text/model';

type Point = [number, number];

/** Smallest size when resizing, in points. */
const SMALLEST = 4;

/** The unit square, turned and mirrored in every way. */
const TURNS: readonly Matrix[] = [
  [1, 0, 0, 1, 0, 0], [0, 1, -1, 0, 1, 0], [-1, 0, 0, -1, 1, 1], [0, -1, 1, 0, 0, 1],
  [-1, 0, 0, 1, 1, 0], [0, 1, 1, 0, 0, 0], [1, 0, 0, -1, 0, 1], [0, -1, -1, 0, 1, 1],
];

const unitCorners = (matrix: Matrix): Point[] => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => applyMatrix(matrix, u!, v!));

/** The visible part of a picture in its own unit square. All of it, unless it is cropped. */
function visiblePart({ matrix, box }: ImageInfo): [u0: number, v0: number, u1: number, v1: number] {
  const back = invertMatrix(matrix);
  const corners = unitCorners(matrix);
  const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
  const whole = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  if (!back || box.every((v, i) => Math.abs(v - whole[i]!) < 1)) return [0, 0, 1, 1];
  const points = [applyMatrix(back, box[0], box[1]), applyMatrix(back, box[2], box[1]), applyMatrix(back, box[2], box[3]), applyMatrix(back, box[0], box[3])];
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  const [us, vs] = [points.map(([u]) => clamp(u)), points.map(([, v]) => clamp(v))];
  return [Math.min(...us), Math.min(...vs), Math.max(...us), Math.max(...vs)];
}

/** The corners of what can be seen of a picture, on the displayed page. Opposite ones are two apart. */
export function cornersOf(image: ImageInfo, toView: Matrix, matrix = image.matrix): Point[] {
  const [u0, v0, u1, v1] = visiblePart(image);
  return unitCorners(multiplyMatrix(multiplyMatrix([u1 - u0, 0, 0, v1 - v0, u0, v0], matrix), toView));
}

/** Applies a change of the displayed page to a matrix of the page itself. */
const inView = (matrix: Matrix, toView: Matrix, change: Matrix): Matrix => {
  const back = invertMatrix(toView);
  return back ? multiplyMatrix(multiplyMatrix(multiplyMatrix(matrix, toView), change), back) : matrix;
};

export const moveMatrix = (matrix: Matrix, toView: Matrix, dx: number, dy: number): Matrix => inView(matrix, toView, [1, 0, 0, 1, dx, dy]);

/** Resizes a picture while one corner is dragged: `anchor` stays where it is, the corner at `from` goes as near to `to` as the proportions allow. */
export function scaleMatrix(matrix: Matrix, toView: Matrix, anchor: Point, from: Point, to: Point): Matrix {
  const [dx, dy] = [from[0] - anchor[0], from[1] - anchor[1]];
  const length = Math.hypot(dx, dy) || 1;
  const k = Math.max(SMALLEST / length, ((to[0] - anchor[0]) * dx + (to[1] - anchor[1]) * dy) / length ** 2);
  return inView(matrix, toView, [k, 0, 0, k, anchor[0] * (1 - k), anchor[1] * (1 - k)]);
}

/**
 * Where another picture goes in the unit square of this one: as large as
 * possible without cropping it, or over the visible part if this one is
 * cropped. It stands upright, whichever way the old one was stored.
 */
export function fitPicture(image: ImageInfo, { width, height }: { width: number; height: number }, toView: Matrix): Matrix {
  const place = multiplyMatrix(image.matrix, toView);
  const lengths = (m: Matrix): Point => [Math.hypot(m[0], m[1]) || 1, Math.hypot(m[2], m[3]) || 1];
  // Upright means that its lower edge runs to the right and, seen from there, its side goes up.
  const upright = TURNS.map((turn) => ({ turn, placed: multiplyMatrix(turn, place) }))
    .filter(({ placed: [a, b, c, d] }) => a * d - b * c < 0)
    .reduce((best, next) => (next.placed[0] / lengths(next.placed)[0] > best.placed[0] / lengths(best.placed)[0] + 1e-6 ? next : best));
  const [w, h] = lengths(upright.placed);

  const part = visiblePart(image);
  const isCropped = part[2] - part[0] < 0.999 || part[3] - part[1] < 0.999;
  const back = invertMatrix(upright.turn)!;
  const [[u0, v0], [u1, v1]] = [applyMatrix(back, part[0], part[1]), applyMatrix(back, part[2], part[3])];
  const [spanU, spanV] = [Math.abs(u1 - u0) * w, Math.abs(v1 - v0) * h];
  const ratio = width / height;
  const tall = isCropped ? Math.max(spanU / ratio, spanV) : Math.min(spanU / ratio, spanV);
  const [fitU, fitV] = [(tall * ratio) / w, tall / h];
  return multiplyMatrix([fitU, 0, 0, fitV, (u0 + u1 - fitU) / 2, (v0 + v1 - fitV) / 2], upright.turn);
}
