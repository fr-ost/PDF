/** Safe output file names. Original files are never overwritten: every output gets a new name. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
/** Longest name without its ending. */
const MAX_LENGTH = 120;
/** Kept free for what the tools add to a document's name; the longest is "-pages-1_3_5_7_9-and-1995-more (2)". */
const ROOM = 36;
/** Endings of the files that the tools take, however many a name has collected ("Contract.pdf.pdf"). */
const KNOWN_ENDINGS = /(\.(pdf|jpe?g|png|webp|gif|bmp|avif))+$/i;

export function sanitizeFileName(name: string, fallback = 'document'): string {
  let clean = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- intentionally removing control characters
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!clean || RESERVED.test(clean)) clean = fallback;
  return clean.slice(0, MAX_LENGTH).trim();
}

/** The name of a document without its ending. A long name is shortened here, so that the suffix that tells the new files apart is never cut off. */
export function baseName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const stem = (dot > 0 ? fileName.slice(0, dot) : fileName).replace(KNOWN_ENDINGS, '');
  return sanitizeFileName(stem).slice(0, MAX_LENGTH - ROOM).trim();
}

/** Makes names unique: "a.pdf", "a (2).pdf", … */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    for (let i = 2; used.has(candidate.toLowerCase()); i++) candidate = `${stem} (${i})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/** e.g. outputName("Report.pdf", "compressed") → "Report-compressed.pdf" */
export function outputName(inputName: string, suffix: string, extension = 'pdf'): string {
  const stem = baseName(inputName);
  return `${stem}${suffix ? `-${sanitizeFileName(suffix)}` : ''}.${extension}`;
}
