/** Everything that was done to a document: what was added, and what changed of its own text, pictures and form fields. */
import type { EditorObject } from '../../pdf/engines/annotations';
import type { Answers, FieldValue, FormField } from '../../pdf/forms/model';
import type { NoteChange } from '../../pdf/notes/model';
import type { BlockChange, BlockEdit, BlockInfo, ImageChange, PageChanges } from '../../pdf/text/model';
import { isEqual } from '../../utils/isEqual';

export interface PageEdits {
  readonly blocks: Readonly<Record<string, BlockChange>>;
  readonly images: Readonly<Record<string, ImageChange>>;
  /** What other apps put above the page. */
  readonly notes: Readonly<Record<string, NoteChange>>;
  /** New answers. A field that several pages show is on each of them. */
  readonly fields: Answers;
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

const EMPTY_PAGE: PageEdits = { blocks: {}, images: {}, notes: {}, fields: {} };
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
  const isEmpty = Object.values(next).every((part) => Object.keys(part as object).length === 0);
  return { ...edits, pages: isEmpty ? without(edits.pages, page) : { ...edits.pages, [page]: next } };
}

function withPart<T extends { id: string }>(parts: Readonly<Record<string, T>>, change: T): Readonly<Record<string, T>> {
  const next = clean(change);
  return Object.keys(next).length === 1 ? without(parts, change.id) : { ...parts, [change.id]: next };
}

export function withBlock(edits: Edits, page: number, block: BlockInfo, patch: Omit<BlockChange, 'id'>): Edits {
  return withPage(edits, page, (own) => {
    const next: BlockChange = { ...own.blocks[block.id], ...patch, id: block.id };
    if (next.edit && isOriginal(block, next.edit)) delete next.edit;
    if (!next.dx && !next.dy) [next.dx, next.dy] = [undefined, undefined];
    return { ...own, blocks: withPart(own.blocks, next) };
  });
}

export function withImage(edits: Edits, page: number, id: string, patch: Omit<ImageChange, 'id'>): Edits {
  return withPage(edits, page, (own) => ({ ...own, images: withPart(own.images, { ...own.images[id], ...patch, id }) }));
}

export function withNote(edits: Edits, page: number, id: string, patch: Omit<NoteChange, 'id'>): Edits {
  return withPage(edits, page, (own) => ({ ...own, notes: withPart(own.notes, { ...own.notes[id], ...patch, id }) }));
}

/** Answers a form field. */
export function withField(edits: Edits, { name, pages, value: original }: FormField, value: FieldValue): Edits {
  const isOriginal = isEqual(value, original);
  return pages.reduce((all, page) => withPage(all, page, (own) => ({ ...own, fields: isOriginal ? without(own.fields, name) : { ...own.fields, [name]: value } })), edits);
}

/** Adds something, or replaces it by its new state. */
export function withObject(edits: Edits, object: EditorObject): Edits {
  const isKnown = edits.objects.some(({ id }) => id === object.id);
  return { ...edits, objects: isKnown ? edits.objects.map((old) => (old.id === object.id ? object : old)) : [...edits.objects, object] };
}

export const withoutObject = (edits: Edits, id: string): Edits => ({ ...edits, objects: edits.objects.filter((object) => object.id !== id) });

/** Whether all letters of a text were removed. */
export const isBlank = (change: BlockChange | undefined): boolean => !!change?.edit?.chars.every((char) => !char.text.trim());

/** The changes of a page for the engine. A part that is drawn separately can be left out of the page. */
export function changesOf(page: PageEdits = EMPTY_PAGE, lifted: Part = {}): Required<PageChanges> {
  const parted = <T extends { id: string }>(changes: Readonly<Record<string, T>>, id: string | undefined): (T | { id: string; isLifted: true })[] => [
    ...Object.values(changes).filter((change) => change.id !== id),
    ...(id === undefined ? [] : [{ ...changes[id], id, isLifted: true as const }]),
  ];
  const blocks = parted(page.blocks, lifted.block).map((change: BlockChange): BlockChange => {
    if (!isBlank(change)) return change;
    const { id, dx, dy, isLifted } = change;
    return isLifted ? clean({ id, dx, dy, deleted: true, isLifted }) : { id, deleted: true };
  });
  const images = parted(page.images, lifted.image);
  return { blocks, images, notes: Object.values(page.notes), fields: page.fields };
}

/** Whether two pages look the same apart from what is drawn separately. */
export function isSameBelow(a: Required<PageChanges>, b: Required<PageChanges>): boolean {
  const below = <T extends { id: string; isLifted?: boolean }>(changes: readonly T[]): unknown[] => changes.map((change) => (change.isLifted ? change.id : change));
  return isEqual({ ...a, blocks: below(a.blocks), images: below(a.images) }, { ...b, blocks: below(b.blocks), images: below(b.images) });
}
