/** Finds something by its id without walking through the list each time. For lists that do not change any more. */
const tables = new WeakMap<object, ReadonlyMap<string, unknown>>();

export function byId<T extends { readonly id: string }>(list: readonly T[] | undefined, id: string): T | undefined {
  if (!list) return undefined;
  let table = tables.get(list) as ReadonlyMap<string, T> | undefined;
  if (!table) tables.set(list, (table = new Map(list.map((item) => [item.id, item]))));
  return table.get(id);
}
