/** Answers simple questions about drawing instructions without running them. */
import { PDFArray, PDFInvalidObject, PDFStream, type PDFDocument } from '@cantoo/pdf-lib';
import { ContentReader, DictToken, NameToken, StringToken } from '../text/lexer';
import { lookup, streamBytes } from '../text/pdfObjects';
import { multiplyMatrix, type Matrix } from './geometry';

/** Whether all instructions of a page can be decoded here. Viewers may know a compression that the library does not. */
export function isPageReadable(doc: PDFDocument, pageIndex: number): boolean {
  const contents = lookup(doc.getPage(pageIndex).node, 'Contents');
  const parts = contents instanceof PDFArray ? contents.asArray().map((_, i) => contents.lookup(i)) : [contents];
  return !parts.some((part) => part instanceof PDFInvalidObject || (part instanceof PDFStream && streamBytes(part) === undefined));
}

/** The operators that refer to a resource by name, and where they look for it. */
const RESOURCE_OPERATORS: Readonly<Record<string, string>> = {
  Do: 'XObject', Tf: 'Font', gs: 'ExtGState', sh: 'Shading',
  sc: 'Pattern', scn: 'Pattern', SC: 'Pattern', SCN: 'Pattern',
  BDC: 'Properties', DP: 'Properties',
};

/** The resources that the instructions name, such as `XObject/Im1`. Colour spaces are left out. */
export function namedResources(content: Uint8Array): Set<string> {
  const names = new Set<string>();
  const reader = new ContentReader(content);
  for (let op = reader.next(); op; op = reader.next()) {
    const kind = RESOURCE_OPERATORS[op.op];
    if (kind) for (const arg of op.args) if (arg instanceof NameToken) names.add(`${kind}/${arg.name}`);
  }
  return names;
}

/** The strings that mark a part of the instructions, with their keys, such as the text to copy instead of what is drawn. */
export function* markedStrings(content: Uint8Array): Generator<[key: string, bytes: Uint8Array]> {
  const reader = new ContentReader(content);
  for (let op = reader.next(); op; op = reader.next()) {
    if (op.op !== 'BDC' && op.op !== 'DP') continue;
    const properties = op.args[1];
    if (!(properties instanceof DictToken)) continue;
    for (const [key, value] of properties.entries) if (value instanceof StringToken) yield [key, value.bytes];
  }
}

/** Counts what the instructions leave open, and the `Q` that close nothing. */
export function looseEnds(content: Uint8Array): { openScopes: number; strayRestores: number; openText: boolean } {
  let openScopes = 0;
  let strayRestores = 0;
  let openText = false;
  const reader = new ContentReader(content);
  for (let op = reader.next(); op; op = reader.next()) {
    if (op.op === 'q') openScopes++;
    else if (op.op === 'Q' && openScopes > 0) openScopes--;
    else if (op.op === 'Q') strayRestores++;
    else if (op.op === 'BT' || op.op === 'ET') openText = op.op === 'BT';
  }
  return { openScopes, strayRestores, openText };
}

/** A picture or form that is drawn, and the coordinates it is drawn in. */
export interface DrawnObject {
  name: string;
  matrix: Matrix;
}

export function drawnObjects(content: Uint8Array): DrawnObject[] {
  const drawn: DrawnObject[] = [];
  const saved: Matrix[] = [];
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  const reader = new ContentReader(content);
  for (let op = reader.next(); op; op = reader.next()) {
    if (op.op === 'q') saved.push(matrix);
    else if (op.op === 'Q') matrix = saved.pop() ?? matrix;
    else if (op.op === 'cm') {
      const numbers = op.args.slice(-6);
      if (numbers.length === 6 && numbers.every((n) => typeof n === 'number')) matrix = multiplyMatrix(numbers as Matrix, matrix);
    } else if (op.op === 'Do') {
      const object = op.args.at(-1);
      if (object instanceof NameToken) drawn.push({ name: object.name, matrix });
    }
  }
  return drawn;
}
