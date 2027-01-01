/**
 * Gives every page, form, pattern and drawn font a /Resources dictionary of
 * its own that lists only what it uses.
 *
 * Many writers keep one dictionary for all pages, put it on the page tree, or
 * repeat it in forms and in the defaults for form fields. As long as one of
 * these is in use, so are the pictures and texts of all other pages, and they
 * would stay in the file after their page is gone.
 *
 * Instructions that cannot be decoded here may use all that is in their list.
 */
import { PDFArray, PDFDict, PDFName, PDFRef, PDFStream, type PDFContext, type PDFDocument, type PDFObject } from '@cantoo/pdf-lib';
import { pageBytes } from '../text/content';
import { getArray, getDict, getName, getStream, name, streamBytes } from '../text/pdfObjects';
import { isPageReadable, namedResources } from './contentScan';
import { allDictionaries, type FoundDictionary } from './objects';

/** Kept as they are: they hold no content, and a default colour space is used without being named. */
const COLOURS = ['ColorSpace', 'ProcSet'];
/** Form fields are made of letters and colours only. */
const FIELD_DEFAULTS = ['Font', 'Encoding', ...COLOURS];
/** What a page shows can be in these: pictures, forms and masks. */
const CONTENT = ['XObject', 'Pattern', 'ExtGState'];

/** Named by instructions that can't be decoded: any resource may be in use. */
const ANY = '*';
/** Named as well if something on a removed page uses the same list. */
const UNCLEAR = '?';

/** For each list of fonts, pictures and so on: the pages, forms, patterns and fonts that look something up in it. */
type Users = Map<PDFDict, Set<PDFDict>>;
/** Resources by name, such as `XObject/Im1`, with the entries that define them. */
type Resources = Map<string, [PDFName, PDFObject]>;

/**
 * `removedPages` will be gone afterwards. Returns the pages that may need the
 * pictures of these: they have the same list, and what they use of it cannot
 * be read.
 */
export function separateResources(doc: PDFDocument, removedPages: ReadonlySet<number>): number[] {
  const pages = doc.getPages().map(({ node }, index) => ({ node, index, resources: inheritedResources(node) }));
  const lookUp = (use: ResourceUse, { node, index, resources }: (typeof pages)[number]) => {
    const names = isPageReadable(doc, index) ? namedResources(pageBytes(doc, index)) : [ANY];
    return use.resolve(node, resources, [...names, ...annotationDrawings(node).flatMap((drawing) => [...use.borrowed(drawing)])]);
  };
  const removed = new ResourceUse(doc.context);
  for (const page of pages) if (removedPages.has(page.index)) lookUp(removed, page);

  const kept = new ResourceUse(doc.context, removed.users);
  const unclear: number[] = [];
  // The old dictionaries are needed until the last new one is made.
  const changes: { owner: PDFDict; key: string; value: PDFDict | undefined }[] = [];
  for (const page of pages) {
    if (removedPages.has(page.index)) continue;
    const { found, missing } = lookUp(kept, page);
    changes.push({ owner: page.node, key: 'Resources', value: listOf(found, page.resources) });
    if (missing.has(UNCLEAR)) unclear.push(page.index);
  }
  const pageNodes = new Set<PDFDict>(pages.map(({ node }) => node));
  for (const item of allDictionaries(doc)) {
    const owner = item.dict;
    const defaults = getDict(owner, 'DR');
    if (defaults) changes.push({ owner, key: 'DR', value: pick(defaults, FIELD_DEFAULTS) });
    const resources = pageNodes.has(owner) ? undefined : getDict(owner, 'Resources');
    if (!resources) continue;
    if (owner.has(name('Kids'))) changes.push({ owner, key: 'Resources', value: undefined }); // the page tree
    else if (instructionsOf(item).length > 0) changes.push({ owner, key: 'Resources', value: listOf(kept.resolve(owner, resources, kept.named(item)).found, resources) });
  }
  for (const { owner, key, value } of changes) {
    if (value) owner.set(name(key), value);
    else owner.delete(name(key));
  }
  return unclear;
}

/** A dictionary with only those resources of an old one that are needed. */
function listOf(needed: Resources, old: PDFDict): PDFDict {
  const list = pick(old, COLOURS);
  for (const [resource, [key, value]] of needed) {
    const kind = kindOf(resource);
    const entries = getDict(list, kind) ?? PDFDict.withContext(old.context);
    entries.set(key, value);
    list.set(name(kind), entries);
  }
  return list;
}

/** Works out which resources are used, both directly and by what is drawn with them. */
class ResourceUse {
  readonly users: Users = new Map();
  private readonly indexes = new Map<PDFDict, Map<string, [PDFName, PDFObject]>>();
  private readonly names = new Map<PDFDict, Set<string>>();
  private readonly borrowings = new Map<PDFDict, Set<string>>();

  /** `removed`: users that will be gone. */
  constructor(
    private readonly context: PDFContext,
    private readonly removed: Users = new Map(),
  ) {}

  /** What is named in the instructions of a form, a pattern or the letters of a font. */
  named(found: FoundDictionary): Set<string> {
    let names = this.names.get(found.dict);
    if (!names) {
      names = new Set(instructionsOf(found).map(streamBytes).flatMap((content) => (content ? [...namedResources(content)] : [ANY])));
      this.names.set(found.dict, names);
    }
    return names;
  }

  /**
   * What a form, pattern, font or graphics state looks up in the resources of
   * its surroundings, because its own do not have it. Not allowed for most of
   * them, but common.
   */
  borrowed(value: PDFObject): Set<string> {
    const object = value instanceof PDFRef ? this.context.lookup(value) : value;
    const dict = object instanceof PDFStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) return new Set();
    const known = this.borrowings.get(dict);
    if (known) return known;
    this.borrowings.set(dict, new Set()); // in case it draws itself
    const names = [...this.named(object instanceof PDFStream ? { dict, stream: object } : { dict })];
    // A graphics state may select a mask and a font.
    for (const part of [getStream(getDict(dict, 'SMask'), 'G'), getArray(dict, 'Font')?.get(0)]) if (part) names.push(...this.borrowed(part));
    const { missing } = this.resolve(dict, getDict(dict, 'Resources'), names);
    this.borrowings.set(dict, missing);
    return missing;
  }

  /** Looks up what a page, a form and so on names in its own resources, with all that this needs in turn. The rest is `missing`. */
  resolve(user: PDFDict, resources: PDFDict | undefined, names: Iterable<string>): { found: Resources; missing: Set<string> } {
    const found: Resources = new Map();
    const missing = new Set<string>();
    const queue = [...names];
    for (const resource of queue) {
      if (found.has(resource) || missing.has(resource)) continue;
      const kind = kindOf(resource);
      const entries = getDict(resources, kind);
      const entry = entries && this.index(user, entries).get(resource.slice(kind.length + 1));
      if (entry) {
        found.set(resource, entry);
        if (!/^(Shading|Properties)\//.test(resource)) queue.push(...this.borrowed(entry[1]));
      } else {
        missing.add(resource);
        if (resource === ANY) queue.push(...this.all(user, resources));
      }
    }
    if (resources) missing.delete(ANY);
    return { found, missing };
  }

  /** The names of all resources in a dictionary. */
  private all(user: PDFDict, resources: PDFDict | undefined): string[] {
    return (resources?.keys() ?? []).flatMap((key) => {
      const kind = key.decodeText();
      const entries = getDict(resources, kind);
      if (!entries) return [];
      const names = Array.from(this.index(user, entries).keys(), (entry) => `${kind}/${entry}`);
      const isShared = [...(this.removed.get(entries) ?? [])].some((other) => other !== user);
      return isShared && CONTENT.includes(kind) ? [...names, UNCLEAR] : names;
    });
  }

  /** The entries of a list by name. */
  private index(user: PDFDict, entries: PDFDict): Map<string, [PDFName, PDFObject]> {
    this.users.set(entries, (this.users.get(entries) ?? new Set()).add(user));
    let index = this.indexes.get(entries);
    if (!index) {
      index = new Map(entries.entries().map((entry) => [entry[0].decodeText(), entry]));
      this.indexes.set(entries, index);
    }
    return index;
  }
}

const kindOf = (resource: string): string => resource.slice(0, resource.indexOf('/'));

function pick(dict: PDFDict, keys: string[]): PDFDict {
  const picked = PDFDict.withContext(dict.context);
  for (const key of keys) {
    const value = dict.get(name(key));
    if (value) picked.set(name(key), value);
  }
  return picked;
}

/** The resources of a page as viewers see them: each kind comes from the nearest dictionary that has it. */
function inheritedResources(page: PDFDict): PDFDict {
  const all = PDFDict.withContext(page.context);
  const visited = new Set<PDFDict>();
  for (let node: PDFDict | undefined = page; node && !visited.has(node); node = getDict(node, 'Parent')) {
    visited.add(node);
    for (const [kind, value] of getDict(node, 'Resources')?.entries() ?? []) if (!all.has(kind)) all.set(kind, value);
  }
  return all;
}

/** The instructions that the /Resources in a dictionary are for. */
function instructionsOf({ dict, stream }: FoundDictionary): PDFStream[] {
  if (stream) return getName(dict, 'Subtype') === 'Image' ? [] : [stream];
  return streamsIn(dict.context, dict.get(name('CharProcs')) ?? dict.get(name('Contents')));
}

/** Most viewers let annotations borrow resources from the page as well. */
function annotationDrawings(page: PDFDict): PDFStream[] {
  const annots = getArray(page, 'Annots');
  return annots ? annots.asArray().flatMap((_, i) => {
    const annot = annots.lookup(i);
    return annot instanceof PDFDict ? streamsIn(page.context, annot.get(name('AP'))) : [];
  }) : [];
}

/** The stream that a value is, or the streams that it lists. */
function streamsIn(context: PDFContext, value: PDFObject | undefined, depth = 0): PDFStream[] {
  const object = value instanceof PDFRef ? context.lookup(value) : value;
  if (object instanceof PDFStream) return [object];
  const items = object instanceof PDFArray ? object.asArray() : object instanceof PDFDict ? object.values() : [];
  return depth < 2 ? items.flatMap((item) => streamsIn(context, item, depth + 1)) : [];
}
