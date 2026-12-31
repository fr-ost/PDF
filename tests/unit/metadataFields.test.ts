import { describe, expect, it } from 'vitest';
import { readMetadata, writeMetadata, type EditableMetadata } from '../../src/pdf/engines/metadata';
import { source } from '../helpers/fixtures';
import { openWithPdfjs } from '../helpers/pdfjs';

const hex = (bytes: Uint8Array) => `<${Buffer.from(bytes).toString('hex')}>`;

/** A one-page PDF with the given document information (and optionally XMP metadata or a catalog entry). */
function pdf(info: string, options: { xmp?: string; catalog?: string } = {}): Uint8Array {
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${options.xmp ? '/Metadata 5 0 R' : ''} ${options.catalog ?? ''} >>`,
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    `<< ${info} >>`,
    ...(options.xmp ? [`<< /Type /Metadata /Subtype /XML /Length ${Buffer.byteLength(options.xmp)} >>\nstream\n${Buffer.from(options.xmp).toString('latin1')}\nendstream`] : []),
  ];
  const offsets: number[] = [];
  let out = '%PDF-1.4\n';
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const size = objects.length + 1;
  out += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${size} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** What Edit metadata does when the user changes the subject only: it reads all fields and saves them with the new subject. */
async function changeSubject(bytes: Uint8Array): Promise<{ info: Record<string, unknown>; xmp: string }> {
  const shown = await readMetadata(source(bytes));
  const values: EditableMetadata = { title: shown.title, author: shown.author, subject: 'New subject', keywords: shown.keywords, creator: shown.creator, producer: shown.producer, creationDate: shown.creationDate, modificationDate: shown.modificationDate };
  const saved = await writeMetadata(source(bytes), values);
  const meta = await (await openWithPdfjs(saved.bytes)).getMetadata();
  return { info: meta.info as Record<string, unknown>, xmp: meta.metadata?.getRaw() ?? '' };
}

describe('Edit metadata leaves the fields alone that were not edited', () => {
  it('keywords longer than 2,000 characters', async () => {
    const keywords = 'alpha beta gamma '.repeat(200).trim();
    expect((await changeSubject(pdf(`/Keywords (${keywords})`))).info).toMatchObject({ Subject: 'New subject', Keywords: keywords });
  });

  for (const date of ['20140912143021', 'D:2014912143021', "D:20140912143021 +02'00'", 'Fri Sep 12 14:30:21 2014']) {
    it(`a creation date written as “${date}”`, async () => {
      expect((await changeSubject(pdf(`/CreationDate (${date})`))).info).toMatchObject({ Subject: 'New subject', CreationDate: date });
    });
  }

  it('a title and authors that are only in the XMP metadata', async () => {
    const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Title in XMP</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>First Author</rdf:li><rdf:li>Second Author</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>';
    const after = await changeSubject(pdf('', { xmp }));
    expect(after.xmp).toContain('New subject');
    for (const text of ['Title in XMP', 'First Author', 'Second Author']) expect(after.xmp).toContain(text);
  });
});

describe('Edit metadata shows what is in the file', () => {
  it('titles in UTF-8 (PDF 2.0)', async () => {
    const title = 'Grüße aus Köln – Übersicht';
    const bytes = pdf(`/Title ${hex(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(title)]))}`);
    expect((await readMetadata(source(bytes))).title).toBe(title);
    expect((await changeSubject(bytes)).info.Title).toBe(title);
  });

  it('the PDF version, also when the catalog raises it', async () => {
    expect((await readMetadata(source(pdf('', { catalog: '/Version /1.7' })))).pdfVersion).toBe('1.7');
  });
});
