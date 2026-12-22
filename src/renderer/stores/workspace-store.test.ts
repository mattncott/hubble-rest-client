import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeEnvironment,
  makeFolder,
  makeProject,
  makeRequest,
} from '../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../test/support/renderer';
import { AUTOSAVE_DELAY_MS } from '../../shared/constants';
import { DEFAULT_SETTINGS, type Folder, type Project } from '../../shared/models';
import { findItem, findParentId } from '../../shared/tree';
import { useUi } from './ui-store';
import { newRequest, useWorkspace } from './workspace-store';

let api: FakeApi;
const ws = () => useWorkspace.getState();
const project = (id: string) => {
  const found = ws().projects.find((p) => p.id === id);
  if (!found) throw new Error(`no project ${id}`);
  return found;
};
const savedProjects = () => api.workspace.save.mock.calls.map(([p]) => p);
const toasts = () => useUi.getState().toasts.map((t) => `${t.kind}: ${t.message}`);

beforeEach(() => {
  api = installFakeApi();
  vi.useFakeTimers();
});
afterEach(async () => {
  // The store keeps its debounce timers at module level: drain them so tests stay independent.
  await ws().flush();
  vi.useRealTimers();
});

describe('load and refresh', () => {
  it('loads projects, environments and settings', async () => {
    resetStores();
    useWorkspace.setState({ loaded: false });
    const p = makeProject();
    api.workspace.list.mockResolvedValue([p]);
    api.env.list.mockResolvedValue([makeEnvironment()]);
    await ws().load();
    expect(ws()).toMatchObject({ loaded: true, projects: [p], settings: DEFAULT_SETTINGS });
    expect(ws().environments).toHaveLength(1);
    expect(toasts()).toEqual([]);
  });

  it('warns once when secrets are stored unencrypted', async () => {
    resetStores();
    api.settings.get.mockResolvedValue({ ...DEFAULT_SETTINGS, secretsEncrypted: false });
    await ws().load();
    expect(toasts()).toEqual([
      'warning: No system keyring found: secrets are stored unencrypted on this device.',
    ]);
  });

  it('still finishes loading and shows an error when the bridge fails', async () => {
    resetStores();
    useWorkspace.setState({ loaded: false });
    api.workspace.list.mockRejectedValue(
      new Error("Error invoking remote method 'workspace:list': Error: disk gone"),
    );
    await ws().load();
    expect(ws().loaded).toBe(true);
    expect(toasts()).toEqual(['error: Could not load workspace: disk gone']);
  });

  it('refresh re-reads projects and environments', async () => {
    resetStores();
    api.workspace.list.mockResolvedValue([makeProject({ name: 'fresh' })]);
    await ws().refresh();
    expect(ws().projects.map((p) => p.name)).toEqual(['fresh']);
  });
});

describe('creating and editing items (autosaved after 500 ms)', () => {
  let p: Project;
  beforeEach(() => {
    p = makeProject({ id: 'p1' });
    resetStores({ projects: [p] });
  });

  it('creates a project and saves it immediately', async () => {
    const created = await ws().createProject('New');
    expect(created).toMatchObject({ name: 'New', items: [], variables: [] });
    expect(savedProjects()).toEqual([created]);
  });

  it('creates folders and requests, then saves once after the debounce', async () => {
    const folder = ws().createFolder('p1', null, 'F');
    const request = ws().createRequest('p1', folder.id, 'R');
    expect(request).toMatchObject({ name: 'R', method: 'GET', url: '' });
    expect(findParentId(project('p1').items, request.id)).toBe(folder.id);
    expect(api.workspace.save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(api.workspace.save).toHaveBeenCalledTimes(1);
    expect(project('p1').updatedAt).not.toBe(p.updatedAt);
  });

  it('newRequest uses a default name', () => {
    expect(newRequest().name).toBe('New Request');
  });

  it('marks edited requests dirty until they are saved', async () => {
    const request = ws().createRequest('p1', null);
    ws().updateRequest('p1', request.id, (r) => ({ ...r, url: 'http://x' }));
    expect(ws().dirty).toEqual({ [request.id]: true });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(ws().dirty).toEqual({});
  });

  it('keeps the dirty flag when the project changed again while saving', async () => {
    const request = ws().createRequest('p1', null);
    let finishSave: () => void = () => undefined;
    api.workspace.save.mockImplementation(
      () =>
        new Promise(
          (resolve) =>
            (finishSave = () => {
              resolve(undefined);
            }),
        ),
    );
    ws().updateRequest('p1', request.id, (r) => ({ ...r, url: 'a' }));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    ws().updateRequest('p1', request.id, (r) => ({ ...r, url: 'b' }));
    finishSave();
    await vi.advanceTimersByTimeAsync(0);
    expect(ws().dirty[request.id]).toBe(true);
    api.workspace.save.mockResolvedValue(undefined);
  });

  it('updateRequest ignores folders with the same id', () => {
    const folder = ws().createFolder('p1', null, 'F');
    ws().updateRequest('p1', folder.id, (r) => ({ ...r, name: 'changed' }));
    expect(findItem(project('p1').items, folder.id)?.name).toBe('F');
  });

  it('renames projects and items, ignoring blank names', () => {
    const request = ws().createRequest('p1', null);
    ws().rename('p1', null, '  Renamed  ');
    ws().rename('p1', request.id, 'Req');
    ws().rename('p1', request.id, '   ');
    expect(project('p1').name).toBe('Renamed');
    expect(findItem(project('p1').items, request.id)?.name).toBe('Req');
  });

  it('updateProject applies a change and schedules a save', async () => {
    ws().updateProject('p1', (x) => ({
      ...x,
      variables: [{ key: 'k', value: 'v', secret: false, enabled: true }],
    }));
    expect(project('p1').variables).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(api.workspace.save).toHaveBeenCalledTimes(1);
  });

  it('reports a failed save', async () => {
    api.workspace.save.mockRejectedValue(new Error('disk full'));
    ws().createRequest('p1', null);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(toasts()).toEqual(['error: Could not save project: disk full']);
  });
});

describe('flush', () => {
  it('writes pending project and environment saves right away', async () => {
    const env = makeEnvironment();
    resetStores({
      projects: [makeProject({ id: 'p1' }), makeProject({ id: 'p2' })],
      environments: [env],
    });
    ws().createRequest('p1', null);
    ws().createRequest('p2', null);
    await ws().saveEnvironment({ ...env, name: 'typed' }, true);

    await ws().flush();
    expect(
      savedProjects()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['p1', 'p2']);
    expect(api.env.save).toHaveBeenCalledWith({ ...env, name: 'typed' });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(api.workspace.save).toHaveBeenCalledTimes(2);
  });

  it('can flush a single project', async () => {
    resetStores({ projects: [makeProject({ id: 'p1' }), makeProject({ id: 'p2' })] });
    ws().createRequest('p1', null);
    ws().createRequest('p2', null);
    await ws().flush('p1');
    expect(savedProjects().map((p) => p.id)).toEqual(['p1']);
    await ws().flush('p1'); // Nothing pending: no second save.
    expect(api.workspace.save).toHaveBeenCalledTimes(1);
  });

  it('skips a pending save for a project that was removed meanwhile', async () => {
    resetStores({ projects: [makeProject({ id: 'p1' })] });
    ws().createRequest('p1', null);
    useWorkspace.setState({ projects: [] });
    await ws().flush();
    expect(api.workspace.save).not.toHaveBeenCalled();
  });
});

describe('duplicate, remove and move', () => {
  let inner: Folder;
  let outer: Folder;
  beforeEach(() => {
    const leaf = makeRequest({ id: 'leaf', name: 'Leaf' });
    inner = makeFolder([leaf], { id: 'inner', name: 'Inner' });
    outer = makeFolder([inner], { id: 'outer', name: 'Outer' });
    resetStores({
      projects: [
        makeProject({
          id: 'p1',
          name: 'One',
          items: [outer, makeRequest({ id: 'top', name: 'Top' })],
        }),
        makeProject({ id: 'p2', name: 'Two' }),
      ],
    });
  });

  it('duplicates an item right after the original with fresh ids', async () => {
    await ws().duplicate('p1', 'top');
    const names = project('p1').items.map((i) => i.name);
    expect(names).toEqual(['Outer', 'Top', 'Top (copy)']);
    expect(project('p1').items[2]?.id).not.toBe('top');
  });

  it('duplicating a folder makes tags that point inside it follow the copies', async () => {
    const url = 'http://x/{{$response requestId:leaf}}/{{$response requestId:top}}';
    const user = makeRequest({ id: 'user', url });
    ws().updateProject('p1', (p) => ({
      ...p,
      items: [makeFolder([inner, user], { id: 'outer' }), ...p.items.slice(1)],
    }));
    await ws().duplicate('p1', 'outer');
    const [original, copy] = project('p1').items as Folder[];
    const [copiedInner, copiedUser] = copy?.items ?? [];
    const leafId = (copiedInner as Folder).items[0]?.id ?? '';
    expect(leafId).not.toBe('leaf');
    expect(copiedUser).toMatchObject({
      url: `http://x/{{$response requestId:${leafId}}}/{{$response requestId:top}}`,
    });
    expect(original?.items[1]).toMatchObject({ url });
  });

  it('duplicates a whole project and saves the copy', async () => {
    await ws().duplicate('p1', null);
    expect(ws().projects.map((p) => p.name)).toEqual(['One', 'Two', 'One (copy)']);
    expect(savedProjects().map((p) => p.name)).toEqual(['One (copy)']);
  });

  it('ignores duplicate requests for unknown projects or items', async () => {
    await ws().duplicate('nope', null);
    await ws().duplicate('p1', 'nope');
    expect(ws().projects).toHaveLength(2);
  });

  it('removes items, and deletes projects on disk', async () => {
    await ws().remove('p1', 'inner');
    expect(findItem(project('p1').items, 'leaf')).toBeUndefined();

    await ws().remove('p2', null);
    expect(api.workspace.delete).toHaveBeenCalledWith('p2');
    expect(ws().projects.map((p) => p.id)).toEqual(['p1']);
  });

  it('deletes the response history of every removed request', async () => {
    await ws().remove('p1', 'top');
    expect(api.history.delete).toHaveBeenLastCalledWith(['top']);
    await ws().remove('p1', 'outer');
    expect(api.history.delete).toHaveBeenLastCalledWith(['leaf']);
    await ws().remove('p1', 'nope');
    await ws().remove('p2', null); // No requests: nothing to delete.
    expect(api.history.delete).toHaveBeenCalledTimes(2);
  });

  it('deletes history only after the delete is on disk, and not when it failed', async () => {
    const order: string[] = [];
    api.workspace.save.mockImplementation(() => {
      order.push('save');
      return Promise.resolve(undefined);
    });
    api.history.delete.mockImplementation(() => {
      order.push('history');
      return Promise.resolve(undefined);
    });
    await ws().remove('p1', 'top');
    expect(order).toEqual(['save', 'history']);

    api.workspace.save.mockRejectedValue(new Error('disk'));
    api.workspace.delete.mockRejectedValue(new Error('locked'));
    await ws().remove('p1', 'outer');
    await ws().remove('p1', null);
    expect(api.history.delete).toHaveBeenCalledOnce();
  });

  it('reports a failed history delete', async () => {
    api.history.delete.mockRejectedValue(new Error('busy'));
    await ws().remove('p1', null);
    await vi.waitFor(() => {
      expect(toasts()).toContain('error: Could not delete response history: busy');
    });
  });

  it('keeps a project whose delete failed, and says so', async () => {
    api.workspace.delete.mockRejectedValue(new Error('locked'));
    await ws().remove('p2', null);
    expect(ws().projects).toHaveLength(2);
    expect(toasts()).toEqual(['error: Could not delete project: locked']);
  });

  it('moves an item into another folder of the same project', () => {
    ws().move('p1', 'top', 'p1', 'inner');
    expect(findParentId(project('p1').items, 'top')).toBe('inner');
  });

  it('moves an item to another project', () => {
    ws().move('p1', 'outer', 'p2', null);
    expect(findItem(project('p1').items, 'outer')).toBeUndefined();
    expect(findItem(project('p2').items, 'leaf')).toBeDefined();
  });

  it('refuses to move a folder into itself or a descendant, or onto its current parent', () => {
    const before = project('p1');
    ws().move('p1', 'outer', 'p1', 'outer');
    ws().move('p1', 'outer', 'p1', 'inner');
    ws().move('p1', 'leaf', 'p1', 'inner');
    ws().move('p1', 'missing', 'p1', null);
    ws().move('missing', 'leaf', 'p1', null);
    expect(project('p1')).toBe(before);
  });

  it('moves a nested item to the project root', () => {
    ws().move('p1', 'leaf', 'p1', null);
    expect(findParentId(project('p1').items, 'leaf')).toBeNull();
  });
});

describe('environments and settings', () => {
  beforeEach(() => {
    resetStores();
  });

  it('debounces environment saves and writes only the latest version', async () => {
    const env = makeEnvironment({ name: 'a' });
    await ws().saveEnvironment(env, true);
    await ws().saveEnvironment({ ...env, name: 'ab' }, true);
    expect(api.env.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(api.env.save).toHaveBeenCalledExactlyOnceWith({ ...env, name: 'ab' });
  });

  it('skips a debounced save for an environment deleted in the meantime', async () => {
    const env = makeEnvironment();
    await ws().saveEnvironment(env, true);
    useWorkspace.setState({ environments: [] });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(api.env.save).not.toHaveBeenCalled();
  });

  it('reports a failed environment save', async () => {
    api.env.save.mockRejectedValue(new Error('nope'));
    await ws().saveEnvironment(makeEnvironment());
    expect(toasts()).toEqual(['error: Could not save environment: nope']);
  });

  it('deleting the active environment clears the selection', async () => {
    const env = makeEnvironment();
    resetStores({ environments: [env], settings: { activeEnvironmentId: env.id } });
    await ws().saveEnvironment(env, true); // A pending save is cancelled by the delete.
    await ws().deleteEnvironment(env.id);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(ws().environments).toEqual([]);
    expect(ws().settings.activeEnvironmentId).toBeNull();
    expect(api.settings.update).toHaveBeenCalledWith({ activeEnvironmentId: null });
    expect(api.env.save).not.toHaveBeenCalled();
  });

  it('deleting another environment keeps the active one', async () => {
    const env = makeEnvironment();
    resetStores({
      environments: [env, makeEnvironment({ id: 'other' })],
      settings: { activeEnvironmentId: env.id },
    });
    await ws().deleteEnvironment('other');
    expect(ws().settings.activeEnvironmentId).toBe(env.id);
    expect(api.settings.update).not.toHaveBeenCalled();
  });

  it('reports a failed environment delete', async () => {
    api.env.delete.mockRejectedValue(new Error('busy'));
    resetStores({ environments: [makeEnvironment({ id: 'e' })] });
    await ws().deleteEnvironment('e');
    expect(ws().environments).toHaveLength(1);
    expect(toasts()).toEqual(['error: Could not delete environment: busy']);
  });

  it('applies settings optimistically and reports failures', async () => {
    api.settings.update.mockRejectedValueOnce(new Error('denied'));
    await ws().updateSettings({ sidebarWidth: 321 });
    expect(ws().settings.sidebarWidth).toBe(321);
    expect(toasts()).toEqual(['error: Could not save settings: denied']);
  });
});
