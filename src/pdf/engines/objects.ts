/** Walking through everything a document consists of. */
import { PDFArray, PDFDict, PDFRef, PDFStream, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';

export interface FoundDictionary {
  dict: PDFDict;
  /** The stream that the dictionary describes, if it belongs to one. */
  stream?: PDFStream;
}

/** Every dictionary of a document, also those that are written inside another object. */
export function* allDictionaries(doc: PDFDocument): Generator<FoundDictionary> {
  const { context, catalog } = doc;
  const stack: PDFObject[] = context.enumerateIndirectObjects().map(([, object]) => object);
  if (!(context.trailerInfo.Root instanceof PDFRef)) stack.push(catalog);
  for (let object = stack.pop(); object; object = stack.pop()) {
    const dict = object instanceof PDFStream ? object.dict : object;
    if (dict instanceof PDFDict) {
      yield object instanceof PDFStream ? { dict, stream: object } : { dict };
      for (const value of dict.values()) stack.push(value);
    } else if (dict instanceof PDFArray) {
      for (const item of dict.asArray()) stack.push(item);
    }
  }
}
