/** Moving and resizing what is on a page: added objects and the document's own pictures. */
import { describe, expect, it } from 'vitest';
import { clampToPage, handlesOf, moveObject, objectBounds, resizeObject } from '@/features/editor/objects';
import { cornersOf, fitPicture, moveMatrix, scaleMatrix } from '@/features/editor/pictures';
import { applyMatrix, multiplyMatrix, type Matrix } from '@/pdf/matrix';
import type { EditorObject } from '@/pdf/engines/annotations';
import type { ImageInfo } from '@/pdf/text/model';

const base = { page: 0, opacity: 1 };
const rect: EditorObject = { ...base, id: '1', type: 'rect', x: 10, y: 10, w: 100, h: 50, stroke: '#000000', strokeWidth: 1, fill: null };
const image: EditorObject = { ...base, id: '2', type: 'image', x: 0, y: 0, w: 100, h: 50, assetId: 'a' };
const highlight: EditorObject = { ...base, id: '3', type: 'highlight', color: '#ffff00', areas: [{ x: 10, y: 10, w: 100, h: 10 }, { x: 10, y: 25, w: 50, h: 10 }] };
const text: EditorObject = { ...base, id: '4', type: 'text', x: 20, y: 30, align: 'left', chars: [], styles: [] };
const sizeOfText = (): { width: number; height: number } => ({ width: 40, height: 12 });

describe('added objects', () => {
  it('move as a whole', () => {
    expect(moveObject(rect, 5, -5)).toMatchObject({ x: 15, y: 5, w: 100, h: 50 });
    expect(moveObject({ ...base, id: 'l', type: 'line', x1: 0, y1: 0, x2: 10, y2: 20, color: '#000000', width: 1 }, 5, 6)).toMatchObject({ x1: 5, y1: 6, x2: 15, y2: 26 });
    expect(moveObject({ ...base, id: 'd', type: 'draw', points: [0, 1, 2, 3], color: '#000000', width: 1 }, 5, 6)).toMatchObject({ points: [5, 7, 7, 9] });
    expect(moveObject(highlight, 1, 2)).toMatchObject({ areas: [{ x: 11, y: 12, w: 100, h: 10 }, { x: 11, y: 27, w: 50, h: 10 }] });
    expect(moveObject(text, 1, 1)).toMatchObject({ x: 21, y: 31 });
  });

  it('know the area they cover', () => {
    expect(objectBounds(rect, sizeOfText)).toEqual({ x: 10, y: 10, w: 100, h: 50 });
    expect(objectBounds(highlight, sizeOfText)).toEqual({ x: 10, y: 10, w: 100, h: 25 });
    expect(objectBounds(text, sizeOfText)).toEqual({ x: 20, y: 30, w: 40, h: 12 });
    expect(objectBounds({ ...base, id: 'd', type: 'draw', points: [5, 5, 15, 25], color: '#000000', width: 2 }, sizeOfText)).toEqual({ x: 4, y: 4, w: 12, h: 22 });
  });

  it('are resized from the corner that is dragged', () => {
    expect(resizeObject(rect, 'se', 210, 110)).toMatchObject({ x: 10, y: 10, w: 200, h: 100 });
    expect(resizeObject(rect, 'nw', 0, 0)).toMatchObject({ x: 0, y: 0, w: 110, h: 60 });
    // Dragging past the opposite corner turns the box over instead of producing negative sizes.
    expect(resizeObject(rect, 'se', 0, 0)).toMatchObject({ x: 0, y: 0, w: 10, h: 10 });
    expect(resizeObject({ ...highlight, areas: [highlight.areas[0]!] }, 'se', 60, 40)).toMatchObject({ areas: [{ x: 10, y: 10, w: 50, h: 30 }] });
  });

  it('keep the proportions of pictures', () => {
    const r = resizeObject(image, 'se', 300, 60) as { w: number; h: number };
    expect(r.w / r.h).toBeCloseTo(2);
    expect(r.h).toBe(60);
  });

  it('can be resized where that makes sense', () => {
    expect(handlesOf(rect).map(({ id }) => id)).toEqual(['nw', 'ne', 'se', 'sw']);
    expect(handlesOf({ ...base, id: 'l', type: 'arrow', x1: 1, y1: 2, x2: 3, y2: 4, color: '#000000', width: 1 })).toEqual([{ id: 'p1', x: 1, y: 2 }, { id: 'p2', x: 3, y: 4 }]);
    expect(handlesOf(highlight)).toEqual([]);
  });

  it('stay within reach', () => {
    const far = clampToPage(moveObject(rect, 5000, 5000), 600, 800, sizeOfText) as { x: number; y: number };
    expect([far.x, far.y]).toEqual([590, 790]);
  });
});

describe('pictures of the document', () => {
  /** An upright page of 600 × 800 points, and the same one turned by 90°. */
  const upright: Matrix = [1, 0, 0, -1, 0, 800];
  const turned: Matrix = [0, 1, 1, 0, 0, 0];
  const picture = (matrix: Matrix, box?: ImageInfo['box']): ImageInfo => {
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => applyMatrix(matrix, u!, v!));
    const [xs, ys] = [corners.map(([x]) => x), corners.map(([, y]) => y)];
    return { id: 'i', matrix, box: box ?? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], width: 20, height: 10, opacity: 1 };
  };
  const round = (points: readonly (readonly number[])[]): number[][] => points.map((point) => point.map((v) => Math.round(v * 100) / 100 + 0));

  it('have corners on the displayed page', () => {
    expect(round(cornersOf(picture([200, 0, 0, 100, 50, 600]), upright))).toEqual([[50, 200], [250, 200], [250, 100], [50, 100]]);
    expect(round(cornersOf(picture([200, 0, 0, 100, 50, 600]), turned))).toEqual([[600, 50], [600, 250], [700, 250], [700, 50]]);
  });

  it('show their crop, not what is hidden', () => {
    const cropped = picture([200, 0, 0, 100, 50, 600], [100, 620, 150, 660]);
    expect(round(cornersOf(cropped, upright))).toEqual([[100, 180], [150, 180], [150, 140], [100, 140]]);
    expect(round(cornersOf(cropped, upright, [400, 0, 0, 200, 50, 600]))).toEqual([[150, 160], [250, 160], [250, 80], [150, 80]]);
  });

  it('move and grow as seen on the page', () => {
    const matrix: Matrix = [200, 0, 0, 100, 50, 600];
    expect(round([moveMatrix(matrix, upright, 10, 20)])).toEqual([[200, 0, 0, 100, 60, 580]]);
    expect(round([moveMatrix(matrix, turned, 10, 20)])).toEqual([[200, 0, 0, 100, 70, 610]]);
    // The top left corner stays, the opposite one is dragged to twice the distance.
    const grown = scaleMatrix(matrix, upright, [50, 100], [250, 200], [450, 300]);
    expect(round([applyMatrix(multiplyMatrix(grown, upright), 0, 1), applyMatrix(multiplyMatrix(grown, upright), 1, 0)])).toEqual([[50, 100], [450, 300]]);
    // They cannot be turned over or lost.
    const tiny = scaleMatrix(matrix, upright, [50, 100], [250, 200], [-900, -900]);
    expect(tiny[0]).toBeGreaterThan(0);
  });

  /** Where the corners of the new picture are: bottom left, bottom right and top left. */
  const placed = (info: ImageInfo, toView: Matrix, size: { width: number; height: number }): number[][] => {
    const matrix = multiplyMatrix(multiplyMatrix(fitPicture(info, size, toView), info.matrix), toView);
    return round([applyMatrix(matrix, 0, 0), applyMatrix(matrix, 1, 0), applyMatrix(matrix, 0, 1)]);
  };

  it('give their place to another one, centred and uncropped', () => {
    const info = picture([200, 0, 0, 100, 50, 600]);
    expect(placed(info, upright, { width: 100, height: 100 })).toEqual([[100, 200], [200, 200], [100, 100]]);
    expect(placed(info, upright, { width: 400, height: 100 })).toEqual([[50, 175], [250, 175], [50, 125]]);
  });

  it('are replaced by upright ones, however the old one was stored', () => {
    const mirrored = picture([200, 0, 0, -100, 50, 700]);
    expect(placed(mirrored, upright, { width: 200, height: 100 })).toEqual([[50, 200], [250, 200], [50, 100]]);
    const onItsSide = picture([0, 100, -200, 0, 250, 600]);
    expect(placed(onItsSide, upright, { width: 200, height: 100 })).toEqual([[50, 200], [250, 200], [50, 100]]);
    expect(placed(picture([200, 0, 0, 100, 50, 600]), turned, { width: 100, height: 200 })).toEqual([[600, 250], [700, 250], [600, 50]]);
  });

  it('keep their crop when another one takes their place', () => {
    const cropped = picture([200, 0, 0, 100, 50, 600], [100, 620, 150, 660]);
    // The visible part is 50 × 40 points and is covered completely.
    expect(placed(cropped, upright, { width: 100, height: 100 })).toEqual([[100, 185], [150, 185], [100, 135]]);
  });
});
