/**
 * Safe PDF loading for the processing engines.
 *
 * - Verifies the file really is a PDF (header sniffing).
 * - Transparently opens documents protected only by an owner password
 *   (empty user password), exactly as every PDF viewer does.
 * - Decrypts documents when the user supplies the correct password. There is
 *   no password guessing or bypassing of any kind.
 * - Converts parser failures into typed, user-friendly errors.
 */
import { EncryptedPDFError, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from '@cantoo/pdf-lib';
import { PdfToolError } from '../errors';
import { pruneDocument } from './prune';
import { encryptLooseStrings } from './encryptStrings';
import { hasPdfHeader } from '../sniff';
import { passwordAttempts, preparedPassword } from '../passwords';
import './libraryFixes';
import { normalizePageTree } from './pageTree';

export interface PdfSource {
  bytes: Uint8Array;
  name: string;
  password?: string;
}

export interface LoadedPdf {
  doc: PDFDocument;
  /** True if the source file was encrypted (and has now been decrypted). */
  wasEncrypted: boolean;
}

export { hasPdfHeader };

function isPasswordError(err: unknown): boolean {
  return err instanceof Error && /password/i.test(err.message);
}

export interface PdfPermissions {
  printing: false | 'lowResolution' | 'highResolution';
  modifying: boolean;
  copying: boolean;
  annotating: boolean;
  fillingForms: boolean;
  contentAccessibility: boolean;
  documentAssembly: boolean;
}

/**
 * Restrictions set by the author of an owner-password-only file. Such files
 * open without a password, but lifting the restrictions needs the owner
 * password (the Unlock tool), so other tools write them back on save.
 */
const authorRestrictions = new WeakMap<PDFDocument, PdfPermissions>();

function readRestrictions(doc: PDFDocument): PdfPermissions | null {
  const encrypt = doc.context.lookup(doc.context.trailerInfo.Encrypt);
  if (!(encrypt instanceof PDFDict)) return null;
  const p = encrypt.lookup(PDFName.of('P'));
  if (!(p instanceof PDFNumber)) return null;
  const value = p.asNumber() | 0;
  const revision = encrypt.lookup(PDFName.of('R'));
  const modern = !(revision instanceof PDFNumber) || revision.asNumber() >= 3;
  const bit = (n: number) => (value & (1 << (n - 1))) !== 0;
  // Revision 2 only defines bits 3–6.
  const extra = (n: number) => (modern ? bit(n) : true);
  const permissions: PdfPermissions = {
    printing: bit(3) ? (extra(12) ? 'highResolution' : 'lowResolution') : false,
    modifying: bit(4),
    copying: bit(5),
    annotating: bit(6),
    fillingForms: extra(9),
    contentAccessibility: extra(10),
    documentAssembly: extra(11),
  };
  const restricted = permissions.printing !== 'highResolution' || Object.entries(permissions).some(([k, v]) => k !== 'printing' && v === false);
  return restricted ? permissions : null;
}

/** For tools that set or remove protection themselves (Protect, Unlock). */
export function dropAuthorRestrictions(doc: PDFDocument): void {
  authorRestrictions.delete(doc);
}

/**
 * A new document built from pages of other documents (Extract, Split, Merge,
 * Organize) keeps the restrictions of its sources; with several restricted
 * sources, the strictest combination applies.
 */
export function inheritAuthorRestrictions(target: PDFDocument, sources: Iterable<PDFDocument>): void {
  let combined: PdfPermissions | undefined;
  for (const source of sources) {
    const r = authorRestrictions.get(source);
    if (!r) continue;
    if (!combined) {
      combined = { ...r };
      continue;
    }
    const rank = { highResolution: 2, lowResolution: 1 } as const;
    const printing = (p: PdfPermissions['printing']) => (p ? rank[p] : 0);
    combined = {
      printing: printing(r.printing) < printing(combined.printing) ? r.printing : combined.printing,
      modifying: combined.modifying && r.modifying,
      copying: combined.copying && r.copying,
      annotating: combined.annotating && r.annotating,
      fillingForms: combined.fillingForms && r.fillingForms,
      contentAccessibility: combined.contentAccessibility && r.contentAccessibility,
      documentAssembly: combined.documentAssembly && r.documentAssembly,
    };
  }
  if (combined) authorRestrictions.set(target, combined);
}

export function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function stripEncryption(doc: PDFDocument): void {
  const ctx = doc.context;
  const encrypt = ctx.trailerInfo.Encrypt;
  if (encrypt instanceof PDFRef) ctx.delete(encrypt);
  ctx.trailerInfo.Encrypt = undefined;
}

export async function loadPdf(source: PdfSource): Promise<LoadedPdf> {
  const { bytes, name, password } = source;
  if (!bytes || bytes.length === 0) throw new PdfToolError('CORRUPT', 'The file is empty.', name);
  if (!hasPdfHeader(bytes)) throw new PdfToolError('NOT_PDF', 'The file does not start with a PDF header.', name);

  let doc: PDFDocument;
  let wasEncrypted = false;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  } catch (err) {
    if (!(err instanceof EncryptedPDFError) && !(err instanceof Error && err.name === 'EncryptedPDFError')) {
      throw new PdfToolError('CORRUPT', describeParseError(err), name);
    }
    wasEncrypted = true;
    // Without decryption, for what the parser wrongly decrypts or no longer has afterwards.
    const raw = await loadRaw(bytes).catch(() => undefined);
    doc = await openEncrypted(raw ? withFileId(bytes, raw) : bytes, name, password);
    if (raw) {
      // Opened without a password: an owner-only file. Remember its restrictions.
      const restrictions = password ? null : readRestrictions(raw);
      if (restrictions) authorRestrictions.set(doc, restrictions);
      restoreUnencrypted(doc, raw);
    }
    stripEncryption(doc);
  }

  let pageCount: number;
  try {
    normalizePageTree(doc);
    pageCount = doc.getPageCount();
  } catch (err) {
    throw new PdfToolError('CORRUPT', `The page structure is broken (${describeParseError(err)}).`, name);
  }
  if (pageCount === 0) throw new PdfToolError('CORRUPT', 'The document contains no readable pages.', name);
  repairParents(doc);
  reserveMissingNumbers(doc);
  return { doc, wasEncrypted };
}

/** Files may refer to objects that do not exist. New objects must not get their numbers, or they would show up there. */
function reserveMissingNumbers({ context }: PDFDocument): void {
  // Numbers far beyond the last object are nonsense, and no tool adds that many objects.
  const limit = context.largestObjectNumber + 100_000;
  const stack: unknown[] = context.enumerateIndirectObjects().map(([, object]) => object);
  for (let value = stack.pop(); value !== undefined; value = stack.pop()) {
    if (value instanceof PDFRef) {
      if (value.objectNumber <= limit) context.largestObjectNumber = Math.max(context.largestObjectNumber, value.objectNumber);
    } else if (value instanceof PDFStream) stack.push(value.dict);
    else if (value instanceof PDFDict) for (const entry of value.values()) stack.push(entry);
    else if (value instanceof PDFArray) for (const item of value.asArray()) stack.push(item);
  }
}

/**
 * Gives pages without a usable /Parent the page tree node that lists them:
 * whatever a page inherits (size, rotation, resources) is looked up through
 * it. A link to another node stays, because viewers follow it as well.
 */
function repairParents(doc: PDFDocument): void {
  const { context, catalog } = doc;
  const parentKey = PDFName.of('Parent');
  const visited = new Set<unknown>();
  const queue = [catalog.get(PDFName.of('Pages'))];
  for (let ref = queue.pop(); ref; ref = queue.pop()) {
    if (!(ref instanceof PDFRef) || visited.has(ref)) continue;
    visited.add(ref);
    const node = context.lookup(ref);
    const kids = node instanceof PDFDict ? node.lookup(PDFName.of('Kids')) : undefined;
    if (!(kids instanceof PDFArray)) continue;
    for (const kid of kids.asArray()) {
      const child = context.lookup(kid);
      if (!(child instanceof PDFDict) || visited.has(kid)) continue;
      const parent = child.lookup(parentKey);
      if (!(parent instanceof PDFDict && parent.has(PDFName.of('Kids')))) child.set(parentKey, ref);
      queue.push(kid);
    }
  }
}

/** Cross-reference streams are never encrypted, and metadata may not be: the parser "decrypts" both. */
function restoreUnencrypted(doc: PDFDocument, raw: PDFDocument): void {
  doc.context.trailerInfo.Info ??= raw.context.trailerInfo.Info;
  const encrypt = raw.context.lookup(raw.context.trailerInfo.Encrypt);
  const ref = raw.catalog.get(PDFName.of('Metadata'));
  if (!(encrypt instanceof PDFDict) || encrypt.lookup(PDFName.of('EncryptMetadata'))?.toString() !== 'false' || !(ref instanceof PDFRef)) return;
  const plain = raw.context.lookup(ref);
  const decrypted = doc.context.lookup(ref);
  if (plain instanceof PDFRawStream && decrypted instanceof PDFRawStream) doc.context.assign(ref, PDFRawStream.of(decrypted.dict, plain.contents));
}

/** Opens a file without decrypting it. */
export const loadRaw = (bytes: Uint8Array): Promise<PDFDocument> =>
  PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });

/** The library insists on a file identifier; the specification treats a missing one as empty. */
export function withFileId(bytes: Uint8Array, raw: PDFDocument): Uint8Array {
  const { ID, Encrypt } = raw.context.trailerInfo;
  if (ID) return bytes;
  // A file without its end may not say that it is encrypted either.
  const trailer = new TextEncoder().encode(`\ntrailer\n<< /Encrypt ${String(Encrypt)} /ID [<> <>] >>\n`);
  const out = new Uint8Array(bytes.length + trailer.length);
  out.set(bytes);
  out.set(trailer, bytes.length);
  return out;
}

/** All forms in which a file may have a password. The library writes it as UTF-8 for revision 6 of the encryption, but not for revision 5. */
function passwordForms(password: string): Set<string> {
  const prepared = preparedPassword(password);
  return new Set([...passwordAttempts(password), prepared, ...[password, prepared].map((form) => String.fromCharCode(...new TextEncoder().encode(form)))]);
}

async function openEncrypted(bytes: Uint8Array, name: string, password: string | undefined): Promise<PDFDocument> {
  // Owner-password-only files open with an empty user password, like in any viewer.
  for (const attempt of passwordForms(password ?? '')) {
    try {
      return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, password: attempt });
    } catch (err) {
      if (!isPasswordError(err)) {
        throw new PdfToolError('UNSUPPORTED', `This file’s encryption could not be opened (${describeParseError(err)}).`, name);
      }
    }
  }
  if (password) throw new PdfToolError('WRONG_PASSWORD', 'The password is incorrect.', name);
  throw new PdfToolError('ENCRYPTED', 'This document requires a password to open.', name);
}

function describeParseError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.length > 160 ? `${message.slice(0, 157)}…` : message || 'unknown parser error';
}

/** Lightweight inspection used before processing (no full rewrite). */
export async function inspectEncryption(bytes: Uint8Array, name: string): Promise<{ encrypted: boolean; needsPassword: boolean }> {
  if (!hasPdfHeader(bytes)) throw new PdfToolError('NOT_PDF', 'The file does not start with a PDF header.', name);
  let raw: PDFDocument;
  try {
    raw = await loadRaw(bytes);
    if (!raw.isEncrypted) return { encrypted: false, needsPassword: false };
  } catch (err) {
    throw new PdfToolError('CORRUPT', describeParseError(err), name);
  }
  try {
    await PDFDocument.load(withFileId(bytes, raw), { updateMetadata: false, password: '' });
    return { encrypted: true, needsPassword: false };
  } catch {
    return { encrypted: true, needsPassword: true };
  }
}

export const PRODUCER = 'Unique PDF by Unique Labs';

export interface SaveOptions {
  /** Stamp Producer + ModDate (default true). Disabled for metadata editing. */
  stamp?: boolean;
  objectStreams?: boolean;
}

/**
 * Saves a document. Unreachable objects are always removed first: besides
 * keeping files small, this guarantees that stale cross-reference streams,
 * superseded incremental-update objects and removed pages from the source
 * file never leak into the output.
 */
export async function savePdf(doc: PDFDocument, options: SaveOptions = {}): Promise<Uint8Array> {
  const { stamp = true, objectStreams = true } = options;
  if (stamp) {
    doc.setProducer(PRODUCER);
    doc.setModificationDate(new Date());
  }
  // Usage rights (Reader extensions) are signed over the original bytes; any
  // change invalidates them and Adobe Reader would report an error.
  doc.catalog.delete(PDFName.of('Perms'));
  // Keep the author's restrictions (no open password, same permissions). PDF/A can't be encrypted.
  const restrictions = authorRestrictions.get(doc);
  if (restrictions && pdfAPart(doc) === undefined) {
    doc.encrypt({ userPassword: '', ownerPassword: randomPassword(), permissions: restrictions, algorithm: 'AES-256' });
  }
  pruneDocument(doc);
  // PDF/A-1 forbids object and cross-reference streams.
  const useObjectStreams = objectStreams && pdfAPart(doc) !== 1;
  if (doc.context.security) {
    // Embed pending fonts and images first so their objects are covered too.
    await doc.flush();
    encryptLooseStrings(doc, useObjectStreams);
  }
  return doc.save({ useObjectStreams, addDefaultPage: false, updateFieldAppearances: false });
}

/** PDF/A part declared in the catalog XMP (1, 2, 3, 4), if any. */
export function pdfAPart(doc: PDFDocument): number | undefined {
  const meta = doc.catalog.lookup(PDFName.of('Metadata'));
  if (!(meta instanceof PDFRawStream)) return undefined;
  try {
    const xml = new TextDecoder().decode(decodePDFRawStream(meta).decode());
    const m = xml.match(/pdfaid:part\s*=\s*["'](\d)["']|<pdfaid:part>\s*(\d)\s*</);
    return m ? Number(m[1] ?? m[2]) : undefined;
  } catch {
    return undefined;
  }
}

export function isPdfA(doc: PDFDocument): boolean {
  return pdfAPart(doc) !== undefined;
}

export function catalogHas(doc: PDFDocument, key: string): boolean {
  return doc.catalog.has(PDFName.of(key));
}
