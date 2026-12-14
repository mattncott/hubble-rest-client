import type { Id, Project, TreeItem } from '../../../shared/models';

export interface TreeRow {
  kind: 'project' | 'folder' | 'request';
  id: Id;
  projectId: Id;
  /** Containing folder id, or null at the project root (and for projects). */
  parentId: Id | null;
  depth: number;
  name: string;
  method?: string;
  expanded: boolean;
  hasChildren: boolean;
}

function matches(item: TreeItem, filter: string): boolean {
  if (item.name.toLowerCase().includes(filter)) return true;
  if (item.kind === 'request') return item.url.toLowerCase().includes(filter);
  return item.items.some((child) => matches(child, filter));
}

/**
 * Flattens the visible part of the tree into rows (for rendering and keyboard navigation).
 * With a filter, only matching requests/folders and their ancestors show, all expanded.
 */
export function buildTreeRows(
  projects: Project[],
  expanded: Record<Id, boolean>,
  rawFilter: string,
): TreeRow[] {
  const filter = rawFilter.trim().toLowerCase();
  const rows: TreeRow[] = [];

  const walk = (items: TreeItem[], projectId: Id, parentId: Id | null, depth: number): void => {
    for (const item of items) {
      if (filter && !matches(item, filter)) continue;
      if (item.kind === 'request') {
        rows.push({
          kind: 'request',
          id: item.id,
          projectId,
          parentId,
          depth,
          name: item.name,
          method: item.method,
          expanded: false,
          hasChildren: false,
        });
        continue;
      }
      const open = filter !== '' || expanded[item.id] === true;
      rows.push({
        kind: 'folder',
        id: item.id,
        projectId,
        parentId,
        depth,
        name: item.name,
        expanded: open,
        hasChildren: item.items.length > 0,
      });
      if (open) walk(item.items, projectId, item.id, depth + 1);
    }
  };

  for (const project of projects) {
    const visible =
      !filter ||
      project.name.toLowerCase().includes(filter) ||
      project.items.some((i) => matches(i, filter));
    if (!visible) continue;
    const open = filter !== '' || expanded[project.id] === true;
    rows.push({
      kind: 'project',
      id: project.id,
      projectId: project.id,
      parentId: null,
      depth: 0,
      name: project.name,
      expanded: open,
      hasChildren: project.items.length > 0,
    });
    if (open) walk(project.items, project.id, null, 1);
  }
  return rows;
}
