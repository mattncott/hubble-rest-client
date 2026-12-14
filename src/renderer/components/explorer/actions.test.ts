import { beforeEach, describe, expect, it } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { findItem, findParentId } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { deleteWithConfirm, newFolder, newProject, newRequest, renameSelected } from './actions';

let api: FakeApi;
const ui = () => useUi.getState();
const items = (projectId: string) =>
  useWorkspace.getState().projects.find((p) => p.id === projectId)?.items ?? [];

beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        name: 'One',
        items: [makeFolder([makeRequest({ id: 'inner', name: 'Inner' })], { id: 'f', name: 'F' })],
      }),
      makeProject({ id: 'p2' }),
    ],
  });
});

describe('newRequest', () => {
  it('goes inside the selected folder, opens a pinned tab and starts renaming', async () => {
    ui().select({ projectId: 'p1', itemId: 'f' });
    await newRequest();
    const { renamingId, expanded, selection } = ui();
    if (!renamingId) throw new Error('not renaming');
    expect(findParentId(items('p1'), renamingId)).toBe('f');
    expect(expanded).toMatchObject({ p1: true, f: true });
    expect(selection).toEqual({ projectId: 'p1', itemId: renamingId });
    expect(useTabs.getState().tabs).toEqual([
      { projectId: 'p1', requestId: renamingId, preview: false },
    ]);
  });

  it('goes beside a selected request', async () => {
    await newRequest({ projectId: 'p1', itemId: 'inner' });
    expect(findParentId(items('p1'), ui().renamingId ?? '')).toBe('f');
  });

  it('goes to the root of a selected project, or of the first project without a selection', async () => {
    await newRequest({ projectId: 'p2', itemId: null });
    expect(items('p2')).toHaveLength(1);
    await newRequest(null);
    expect(findParentId(items('p1'), ui().renamingId ?? '')).toBeNull();
  });

  it('falls back to the first project when the selected one is gone', async () => {
    await newRequest({ projectId: 'deleted', itemId: 'x' });
    expect(findParentId(items('p1'), ui().renamingId ?? '')).toBeNull();
  });

  it('creates "My Project" when there are no projects yet', async () => {
    resetStores();
    await newRequest();
    expect(useWorkspace.getState().projects.map((p) => p.name)).toEqual(['My Project']);
    expect(api.workspace.save).toHaveBeenCalled();
  });
});

describe('newFolder and newProject', () => {
  it('creates a folder in the target container and starts renaming it', async () => {
    await newFolder({ projectId: 'p1', itemId: 'f' });
    const folder = findItem(items('p1'), ui().renamingId ?? '');
    expect(folder).toMatchObject({ kind: 'folder', name: 'New Folder' });
  });

  it('uses the current selection by default', async () => {
    ui().select({ projectId: 'p2', itemId: null });
    await newFolder();
    expect(items('p2')).toHaveLength(1);
  });

  it('creates, selects, expands and renames a new project', async () => {
    await newProject();
    const created = useWorkspace.getState().projects.at(-1);
    expect(created?.name).toBe('New Project');
    expect(ui()).toMatchObject({
      selection: { projectId: created?.id, itemId: null },
      renamingId: created?.id,
      expanded: { [created?.id ?? '']: true },
    });
  });
});

describe('renameSelected', () => {
  it('renames the selected item, or the project when no item is selected', () => {
    renameSelected();
    expect(ui().renamingId).toBeNull();
    ui().select({ projectId: 'p1', itemId: 'f' });
    renameSelected();
    expect(ui().renamingId).toBe('f');
    ui().select({ projectId: 'p1', itemId: null });
    renameSelected();
    expect(ui().renamingId).toBe('p1');
  });
});

describe('deleteWithConfirm', () => {
  const answer = async (ok: boolean, run: Promise<void>, message: string) => {
    await Promise.resolve();
    expect(ui().confirmState?.message).toBe(message);
    ui().resolveConfirm(ok);
    await run;
  };

  it('names folders and asks before deleting', async () => {
    ui().select({ projectId: 'p1', itemId: 'f' });
    await answer(
      true,
      deleteWithConfirm('p1', 'f'),
      'Delete folder "F" and everything in it? This cannot be undone.',
    );
    expect(items('p1')).toEqual([]);
    expect(ui().selection).toBeNull();
  });

  it('keeps everything when cancelled', async () => {
    await answer(
      false,
      deleteWithConfirm('p1', 'inner'),
      'Delete request "Inner"? This cannot be undone.',
    );
    expect(findItem(items('p1'), 'inner')).toBeDefined();
  });

  it('deletes a whole project', async () => {
    await answer(
      true,
      deleteWithConfirm('p1', null),
      'Delete project "One" and everything in it? This cannot be undone.',
    );
    expect(api.workspace.delete).toHaveBeenCalledWith('p1');
  });

  it('describes an item that cannot be found as an unnamed request', async () => {
    await answer(
      false,
      deleteWithConfirm('p1', 'nope'),
      'Delete request ""? This cannot be undone.',
    );
  });

  it('does nothing for an unknown project', async () => {
    await deleteWithConfirm('nope', null);
    expect(ui().confirmState).toBeNull();
  });
});
