/** Immutable helpers for the project tree. Pure; used by main and renderer. */
import { mapRequestText, remapTags } from './inline';
import type { Folder, Id, Project, RequestDefinition, TreeItem, Variable } from './models';

export function newId(): Id {
  return crypto.randomUUID();
}

/** Deep copy of an item with fresh ids for it and every descendant. */
export function cloneWithNewIds<T extends TreeItem>(item: T): T {
  if (item.kind === 'folder') {
    return { ...item, id: newId(), items: item.items.map(cloneWithNewIds) };
  }
  return { ...structuredClone(item), id: newId() };
}

export function findItem(items: TreeItem[], id: Id): TreeItem | undefined {
  for (const item of items) {
    if (item.id === id) return item;
    if (item.kind === 'folder') {
      const found = findItem(item.items, id);
      if (found) return found;
    }
  }
  return undefined;
}

export function findRequest(items: TreeItem[], id: Id): RequestDefinition | undefined {
  const item = findItem(items, id);
  return item?.kind === 'request' ? item : undefined;
}

/** Id of the folder that contains `id`, `null` for the project root, `undefined` if absent. */
export function findParentId(
  items: TreeItem[],
  id: Id,
  parent: Id | null = null,
): Id | null | undefined {
  for (const item of items) {
    if (item.id === id) return parent;
    if (item.kind === 'folder') {
      const found = findParentId(item.items, id, item.id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Returns a new tree with `fn` applied to the item with `id`. */
export function updateItem(
  items: TreeItem[],
  id: Id,
  fn: (item: TreeItem) => TreeItem,
): TreeItem[] {
  return items.map((item) => {
    if (item.id === id) return fn(item);
    if (item.kind === 'folder') return { ...item, items: updateItem(item.items, id, fn) };
    return item;
  });
}

export function removeItem(items: TreeItem[], id: Id): TreeItem[] {
  return items
    .filter((item) => item.id !== id)
    .map((item) =>
      item.kind === 'folder' ? { ...item, items: removeItem(item.items, id) } : item,
    );
}

/**
 * Inserts `item` into the folder `parentId` (or the root when null).
 * With `afterId`, it goes right after that sibling; otherwise at the end.
 */
export function insertItem(
  items: TreeItem[],
  parentId: Id | null,
  item: TreeItem,
  afterId?: Id,
): TreeItem[] {
  if (parentId === null) {
    const index = afterId === undefined ? -1 : items.findIndex((i) => i.id === afterId);
    return index === -1 ? [...items, item] : items.toSpliced(index + 1, 0, item);
  }
  return items.map((i) => {
    if (i.kind !== 'folder') return i;
    if (i.id === parentId) return { ...i, items: insertItem(i.items, null, item, afterId) };
    return { ...i, items: insertItem(i.items, parentId, item, afterId) };
  });
}

/** True if `id` is `ancestorId` or lives anywhere inside it. */
export function isWithin(items: TreeItem[], ancestorId: Id, id: Id): boolean {
  if (ancestorId === id) return true;
  const ancestor = findItem(items, ancestorId);
  return ancestor?.kind === 'folder' && findItem(ancestor.items, id) !== undefined;
}

export function countRequests(items: TreeItem[]): number {
  return items.reduce((n, i) => n + (i.kind === 'folder' ? countRequests(i.items) : 1), 0);
}

export function forEachRequest(
  items: TreeItem[],
  fn: (request: RequestDefinition, path: Folder[]) => void,
  path: Folder[] = [],
): void {
  for (const item of items) {
    if (item.kind === 'folder') forEachRequest(item.items, fn, [...path, item]);
    else fn(item, path);
  }
}

/** Old → new request ids between a tree and its `cloneWithNewIds` copy. */
export function requestIdMap(original: TreeItem[], copy: TreeItem[]): Map<Id, Id> {
  const oldIds: Id[] = [];
  const newIds: Id[] = [];
  forEachRequest(original, (r) => oldIds.push(r.id));
  forEachRequest(copy, (r) => newIds.push(r.id));
  return new Map(oldIds.map((id, i) => [id, newIds[i] ?? id]));
}

/** Points from-response variables (and tags in values) whose source was copied at the copy. */
export function remapSources(variables: Variable[], ids: ReadonlyMap<Id, Id>): Variable[] {
  return variables.map((v) => {
    const value = remapTags(v.value, ids);
    const next = v.source?.kind === 'response' ? ids.get(v.source.requestId) : undefined;
    return next !== undefined && v.source
      ? { ...v, value, source: { ...v.source, requestId: next } }
      : { ...v, value };
  });
}

/** Points from-response tags anywhere in the items' requests at the copies in `ids`. */
function remapItems<T extends TreeItem>(items: T[], ids: ReadonlyMap<Id, Id>): T[] {
  return items.map((item) =>
    item.kind === 'folder'
      ? { ...item, items: remapItems(item.items, ids) }
      : { ...item, ...mapRequestText(item, (text) => remapTags(text, ids), true) },
  );
}

/** Copies items with fresh ids; tags that point at a copied request follow it. */
export function copyItems<T extends TreeItem>(items: T[]): { items: T[]; ids: Map<Id, Id> } {
  const copies = items.map(cloneWithNewIds);
  const ids = requestIdMap(items, copies);
  return { items: remapItems(copies, ids), ids };
}

export function copyProject(project: Project, now: string): Project {
  const { items, ids } = copyItems(project.items);
  const clone = structuredClone(project);
  return {
    ...clone,
    // From-response variables follow their source request into the copy.
    variables: remapSources(clone.variables, ids),
    id: newId(),
    name: `${project.name} (copy)`,
    items,
    createdAt: now,
    updatedAt: now,
  };
}
