/** Explorer commands shared by the tree, the + menu and keyboard shortcuts. */
import type { Id } from '../../../shared/models';
import { findItem, findParentId } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useUi, type Selection } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';

/** Where a new item goes: inside the selected folder, beside the selected request, or a project root. */
function targetContainer(
  selection: Selection | null,
): { projectId: Id; parentId: Id | null } | null {
  const { projects } = useWorkspace.getState();
  const project = projects.find((p) => p.id === selection?.projectId) ?? projects[0];
  if (!project) return null;
  const itemId = selection?.projectId === project.id ? selection.itemId : null;
  if (itemId === null) return { projectId: project.id, parentId: null };
  const item = findItem(project.items, itemId);
  if (item?.kind === 'folder') return { projectId: project.id, parentId: item.id };
  return { projectId: project.id, parentId: findParentId(project.items, itemId) ?? null };
}

async function ensureContainer(
  at: Selection | null,
): Promise<{ projectId: Id; parentId: Id | null }> {
  const target = targetContainer(at);
  if (target) return target;
  const project = await useWorkspace.getState().createProject('My Project');
  return { projectId: project.id, parentId: null };
}

function reveal(projectId: Id, parentId: Id | null, itemId: Id): void {
  const ui = useUi.getState();
  ui.setExpanded(projectId, true);
  if (parentId) ui.setExpanded(parentId, true);
  ui.select({ projectId, itemId });
}

export async function newRequest(at: Selection | null = useUi.getState().selection): Promise<void> {
  const { projectId, parentId } = await ensureContainer(at);
  const request = useWorkspace.getState().createRequest(projectId, parentId);
  reveal(projectId, parentId, request.id);
  useTabs.getState().open(projectId, request.id, true);
  useUi.getState().setRenaming(request.id);
}

export async function newFolder(at: Selection | null = useUi.getState().selection): Promise<void> {
  const { projectId, parentId } = await ensureContainer(at);
  const folder = useWorkspace.getState().createFolder(projectId, parentId, 'New Folder');
  reveal(projectId, parentId, folder.id);
  useUi.getState().setRenaming(folder.id);
}

export async function newProject(): Promise<void> {
  const project = await useWorkspace.getState().createProject('New Project');
  useUi.getState().select({ projectId: project.id, itemId: null });
  useUi.getState().setExpanded(project.id, true);
  useUi.getState().setRenaming(project.id);
}

export function renameSelected(): void {
  const { selection, setRenaming } = useUi.getState();
  if (selection) setRenaming(selection.itemId ?? selection.projectId);
}

export async function deleteWithConfirm(projectId: Id, itemId: Id | null): Promise<void> {
  const project = useWorkspace.getState().projects.find((p) => p.id === projectId);
  if (!project) return;
  const item = itemId ? findItem(project.items, itemId) : undefined;
  const what =
    itemId === null
      ? `project "${project.name}" and everything in it`
      : item?.kind === 'folder'
        ? `folder "${item.name}" and everything in it`
        : `request "${item?.name ?? ''}"`;
  if (!(await useUi.getState().confirm(`Delete ${what}? This cannot be undone.`))) return;
  await useWorkspace.getState().remove(projectId, itemId);
  useUi.getState().select(null);
}
