/** Answers simple questions about drawing instructions without running them. */
import { PDFArray, PDFInvalidObject, PDFStream, type PDFDocument } from '@cantoo/pdf-lib';
import { ContentReader, DictToken, NameToken, StringToken } from '../text/lexer';
import { lookup, streamBytes } from '../text/pdfObjects';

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
