/** PDFs written object by object, for tests that depend on how a file is put together. */
import { PDFDocument, PDFRawStream, decodePDFRawStream } from '@cantoo/pdf-lib';

/** Writes a PDF from the bodies of its objects. Object 1 is the catalog. */
export function objectPdf(objects: Record<number, string>): Uint8Array {
  const offsets = new Map<number, number>();
  let out = '%PDF-1.7\n';
  for (const [n, body] of Object.entries(objects)) {
    offsets.set(Number(n), out.length);
    out += `${n} 0 obj\n${body}\nendobj\n`;
  }
  const size = Math.max(...offsets.keys()) + 1;
  const entries = Array.from({ length: size }, (_, n) => (offsets.has(n) ? `${String(offsets.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'));
  out += `xref\n0 ${size}\n${entries.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

export const stream = (data: string, dict = ''): string => `<< /Length ${data.length} ${dict} >>\nstream\n${data}\nendstream`;

/** All objects of a file as text, with the streams decoded and the strings readable. */
export async function plainText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => {
      if (!(object instanceof PDFRawStream)) return object.toString();
      let data = object.contents;
      try {
        data = decodePDFRawStream(object).decode();
      } catch {
        // JPEG and other picture formats stay as they are.
      }
      return `${object.dict.toString()}\n${Buffer.from(data).toString('latin1')}`;
    })
    .join('\n')
    .replace(/<([0-9A-Fa-f\s]{2,})>/g, (_, hex: string) => {
      const data = Buffer.from(hex.replace(/\s/g, ''), 'hex');
      return data[0] === 0xfe && data[1] === 0xff ? data.subarray(2).swap16().toString('utf16le') : data.toString('latin1');
    });
}
