/**
 * Drawings of markings, shapes and lines that files describe only in words
 * ("a red line from here to there") and leave to the viewer. They look like
 * those of PDF.js, which draws the pages in the editor.
 */
import { BlendMode, PDFArray, type PDFContext, type PDFDict, type PDFObject, type PDFStream } from '@cantoo/pdf-lib';
import { asNumber, getArray, getDict, getName, getNumber, getNumbers, lookup } from '../text/pdfObjects';
import { num } from '../text/units';

export interface MarkupLook {
  content: string;
  /** What it covers, as x and y of two corners. */
  box: [number, number, number, number];
  /** 1: nothing can be seen through it. */
  opacity: number;
  /** Mixes with the page like the ink of a marker. */
  isMarker?: boolean;
}

/** The same as something that can be stored in a file. */
export const markupDrawing = (context: PDFContext, { content, box, opacity, isMarker }: MarkupLook): PDFStream =>
  context.flateStream(`/G gs ${content}`, {
    Type: 'XObject', Subtype: 'Form', BBox: [...box],
    Resources: { ExtGState: { G: { CA: opacity, ca: opacity, ...(isMarker && { BM: BlendMode.Multiply }) } } },
  });

/** How far the control points of a round quarter are from its ends. */
const ROUND = 0.5523;

const numbersIn = (object: PDFObject | undefined): number[] => (object instanceof PDFArray ? Array.from({ length: object.size() }, (_, i) => asNumber(object.lookup(i)) ?? 0) : []);
const numbersOf = (dict: PDFDict, key: string): number[] => numbersIn(lookup(dict, key));

/** The operator for a colour. Files leave it out, or give one without components, if it does not matter. */
function paint(components: readonly number[], operators: readonly [string, string, string], usual = ''): string {
  const operator = { 1: operators[0], 3: operators[1], 4: operators[2] }[components.length];
  return operator ? `${components.map(num).join(' ')} ${operator}` : usual;
}

const path = (points: readonly number[]): string =>
  Array.from({ length: points.length >> 1 }, (_, i) => `${num(points[2 * i]!)} ${num(points[2 * i + 1]!)} ${i ? 'l' : 'm'}`).join(' ');

/** The marked words, line by line, each as left, bottom, right and top. */
function markedAreas(annotation: PDFDict): [number, number, number, number][] {
  const corners = numbersOf(annotation, 'QuadPoints');
  return Array.from({ length: corners.length >> 3 }, (_, i) => {
    const own = corners.slice(8 * i, 8 * i + 8);
    const [xs, ys] = [own.filter((_, j) => j % 2 === 0), own.filter((_, j) => j % 2 === 1)];
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
}

/** A line of small waves below some words. */
function wave([left, bottom, right, top]: readonly number[]): number[] {
  const height = (top! - bottom!) / 6;
  return Array.from({ length: Math.max(1, Math.ceil((right! - left!) / 2)) + 1 }, (_, i) => [left! + 2 * i, bottom! + (i % 2 ? 0 : height)]).flat();
}

/** What a viewer shows for an annotation that has no drawing. Undefined if that is different in every app. */
export function markupLook(annotation: PDFDict): MarkupLook | undefined {
  const kind = getName(annotation, 'Subtype');
  const color = numbersOf(annotation, 'C');
  const stroke = paint(color, ['G', 'RG', 'K'], '0 G');
  const fill = paint(numbersOf(annotation, 'IC'), ['g', 'rg', 'k']);
  // A colour without components stands for none.
  const hasEdge = !fill || getArray(annotation, 'C')?.size() !== 0;
  const edge = hasEdge ? Math.max(0, getNumber(getDict(annotation, 'BS'), 'W') ?? asNumber(getArray(annotation, 'Border')?.lookup(2)) ?? 1) : 0;
  const pen = `${num(edge || 1)} w ${stroke}`;
  const opacity = getNumber(annotation, 'CA') ?? 1;
  /** `points` are all that matter for its size. */
  const look = (content: string, points: readonly number[], margin: number, isMarker = false): MarkupLook | undefined => {
    const [xs, ys] = [points.filter((_, i) => i % 2 === 0), points.filter((_, i) => i % 2 === 1)];
    if (!ys.length) return undefined;
    return { content, box: [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin], opacity, isMarker };
  };

  switch (kind) {
    case 'Highlight': {
      const areas = markedAreas(annotation);
      return look([paint(color, ['g', 'rg', 'k'], '1 1 0 rg'), ...areas.map(([x0, y0, x1, y1]) => `${[x0, y0, x1 - x0, y1 - y0].map(num).join(' ')} re f`)].join('\n'), areas.flat(), 0, true);
    }
    case 'Underline':
    case 'StrikeOut':
    case 'Squiggly': {
      const areas = markedAreas(annotation);
      const line = (area: (typeof areas)[number]): number[] => {
        const [x0, y0, x1, y1] = area;
        if (kind === 'Squiggly') return wave(area);
        const y = kind === 'Underline' ? y0 + 1.3 : (y0 + y1) / 2;
        return [x0, y, x1, y];
      };
      return look([`${kind === 'Underline' ? 0.571 : 1} w ${stroke}`, ...areas.map((area) => `${path(line(area))} S`)].join('\n'), areas.flatMap(line), 2);
    }
    case 'Square':
    case 'Circle': {
      const rect = getNumbers(annotation, 'Rect', 4);
      if (!rect || (!edge && !fill)) return undefined;
      const [x0, y0, x1, y1] = [Math.min(rect[0]!, rect[2]!) + edge / 2, Math.min(rect[1]!, rect[3]!) + edge / 2, Math.max(rect[0]!, rect[2]!) - edge / 2, Math.max(rect[1]!, rect[3]!) - edge / 2];
      const [x, y, w, h] = [(x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2];
      const curve = (...points: number[]): string => `${points.map((value, i) => num(i % 2 ? y + value * h : x + value * w)).join(' ')} c`;
      const shape = kind === 'Square' ? `${[x0, y0, x1 - x0, y1 - y0].map(num).join(' ')} re`
        : [`${num(x + w)} ${num(y)} m`, curve(1, ROUND, ROUND, 1, 0, 1), curve(-ROUND, 1, -1, ROUND, -1, 0), curve(-1, -ROUND, -ROUND, -1, 0, -1), curve(ROUND, -1, 1, -ROUND, 1, 0), 'h'].join(' ');
      return look(`${pen} ${fill} ${shape} ${!edge ? 'f' : fill ? 'B' : 'S'}`, rect, 0);
    }
    case 'Line': {
      const points = numbersOf(annotation, 'L');
      return look(`${pen} ${path(points)} S`, points, 2 * edge + 1);
    }
    case 'PolyLine':
    case 'Polygon': {
      const points = numbersOf(annotation, 'Vertices');
      const close = kind === 'Polygon' ? 'h ' : '';
      return look(`${pen} ${fill} ${path(points)} ${close}${!hasEdge || fill.toUpperCase() === stroke ? 'f' : fill ? 'B' : 'S'}`, points, 2 * edge + 1);
    }
    case 'Ink': {
      const list = getArray(annotation, 'InkList');
      const strokes = Array.from({ length: list?.size() ?? 0 }, (_, i) => numbersIn(list!.lookup(i)));
      return look([pen, ...strokes.map((points) => `${path(points)} S`)].join('\n'), strokes.flat(), 2 * edge + 1);
    }
    default:
      return undefined;
  }
}
