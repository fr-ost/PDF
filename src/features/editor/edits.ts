/** Everything that was done to a document: what was added, and what changed of its own text and pictures. */
import type { EditorObject } from '../../pdf/engines/annotations';
import type { BlockChange, BlockEdit, BlockInfo, ImageChange, PageChanges } from '../../pdf/text/model';

export interface PageEdits {
  readonly blocks: Readonly<Record<string, BlockChange>>;
  readonly images: Readonly<Record<string, ImageChange>>;
}

export interface Edits {
  /** From back to front. */
  readonly objects: readonly EditorObject[];
  readonly pages: Readonly<Record<number, PageEdits>>;
}

/** A text block or a picture of the page. */
export interface Part {
  block?: string;
  image?: string;
}

const EMPTY_PAGE: PageEdits = { blocks: {}, images: {} };
export const EMPTY_EDITS: Edits = { objects: [], pages: {} };

export const hasChanges = (edits: Edits): boolean => edits.objects.length > 0 || Object.keys(edits.pages).length > 0;

/** Text that is still what it was, so that nothing has to be written for it. */
function isOriginal(block: BlockInfo, { chars, align, left, right }: BlockEdit): boolean {
  const isMoved = (align !== undefined && align !== block.align) || left !== undefined || right !== undefined;
  return !isMoved && chars.length === block.chars.length && chars.every((char, i) => char.from === i && char.style === block.chars[i]!.style && char.text === block.chars[i]!.text);
}

const without = <T>(record: Readonly<Record<string, T>>, key: string | number): Record<string, T> => Object.fromEntries(Object.entries(record).filter(([own]) => own !== String(key)));

/** Drops what is undefined; nothing but the identifier is left of a change without effect. */
const clean = <T extends { id: string }>(change: T): T => Object.fromEntries(Object.entries<unknown>(change).filter(([, value]) => value !== undefined && value !== false)) as T;

function withPage(edits: Edits, page: number, change: (page: PageEdits) => PageEdits): Edits {
  const next = change(edits.pages[page] ?? EMPTY_PAGE);
  const isEmpty = Object.keys(next.blocks).length === 0 && Object.keys(next.images).length === 0;
  return { ...edits, pages: isEmpty ? without(edits.pages, page) : { ...edits.pages, [page]: next } };
}

function withPart<T extends { id: string }>(parts: Readonly<Record<string, T>>, change: T): Readonly<Record<string, T>> {
  const next = clean(change);
  return Object.keys(next).length === 1 ? without(parts, change.id) : { ...parts, [change.id]: next };
}

export function withBlock(edits: Edits, page: number, block: BlockInfo, patch: Omit<BlockChange, 'id'>): Edits {
  return withPage(edits, page, ({ blocks, images }) => {
    const next: BlockChange = { ...blocks[block.id], ...patch, id: block.id };
    if (next.edit && isOriginal(block, next.edit)) delete next.edit;
    if (!next.dx && !next.dy) [next.dx, next.dy] = [undefined, undefined];
    return { blocks: withPart(blocks, next), images };
  });
}

export function withImage(edits: Edits, page: number, id: string, patch: Omit<ImageChange, 'id'>): Edits {
  return withPage(edits, page, ({ blocks, images }) => ({ blocks, images: withPart(images, { ...images[id], ...patch, id }) }));
}

/** Adds something, or replaces it by its new state. */
export function withObject(edits: Edits, object: EditorObject): Edits {
  const isKnown = edits.objects.some(({ id }) => id === object.id);
  return { ...edits, objects: isKnown ? edits.objects.map((old) => (old.id === object.id ? object : old)) : [...edits.objects, object] };
}

export const withoutObject = (edits: Edits, id: string): Edits => ({ ...edits, objects: edits.objects.filter((object) => object.id !== id) });

/** The changes of a page for the engine. A part that is shown separately can be left out of the page. */
export function changesOf(page: PageEdits = EMPTY_PAGE, lifted: Part = {}): Required<PageChanges> {
  const blocks = Object.values(page.blocks).filter(({ id }) => id !== lifted.block).map((change) => (change.edit?.chars.every((char) => !char.text.trim()) ? { id: change.id, deleted: true } : change));
  const images = Object.values(page.images).filter(({ id }) => id !== lifted.image);
  if (lifted.block) blocks.push({ id: lifted.block, deleted: true });
  if (lifted.image) images.push({ id: lifted.image, deleted: true });
  return { blocks, images };
}
