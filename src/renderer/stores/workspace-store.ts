import { create } from 'zustand';
import { AUTOSAVE_DELAY_MS } from '../../shared/constants';
import {
  DEFAULT_SETTINGS,
  type Environment,
  type Folder,
  type Id,
  type Project,
  type RequestDefinition,
  type Settings,
  type TreeItem,
} from '../../shared/models';
import {
  copyItems,
  copyProject,
  findItem,
  findParentId,
  forEachRequest,
  insertItem,
  isWithin,
  newId,
  removeItem,
  updateItem,
} from '../../shared/tree';
import { api, errorText } from '../api';
import { useUi } from './ui-store';

interface WorkspaceState {
  loaded: boolean;
  projects: Project[];
  environments: Environment[];
  settings: Settings;
  /** Requests with edits not yet written to disk (shown as dirty tabs). */
  dirty: Record<Id, true>;

  load: () => Promise<void>;
  /** Re-reads projects and environments from disk (after an import). */
  refresh: () => Promise<void>;

  createProject: (name: string) => Promise<Project>;
  createFolder: (projectId: Id, parentId: Id | null, name: string) => Folder;
  createRequest: (projectId: Id, parentId: Id | null, name?: string) => RequestDefinition;
  rename: (projectId: Id, itemId: Id | null, name: string) => void;
  duplicate: (projectId: Id, itemId: Id | null) => Promise<void>;
  remove: (projectId: Id, itemId: Id | null) => Promise<void>;
  /** Moves an item into `toParentId` (a folder, or the project root when null). */
  move: (fromProjectId: Id, itemId: Id, toProjectId: Id, toParentId: Id | null) => void;
  updateRequest: (
    projectId: Id,
    requestId: Id,
    fn: (r: RequestDefinition) => RequestDefinition,
  ) => void;
  updateProject: (projectId: Id, fn: (p: Project) => Project) => void;
  /** Writes pending changes now (Ctrl+S, and before a send). */
  flush: (projectId?: Id) => Promise<void>;

  /** Saves now; `debounce` batches rapid edits (typing in the variables table). */
  saveEnvironment: (env: Environment, debounce?: boolean) => Promise<void>;
  deleteEnvironment: (id: Id) => Promise<void>;

  updateSettings: (patch: Partial<Settings>) => Promise<void>;
}

const saveTimers = new Map<Id, ReturnType<typeof setTimeout>>();
const envSaveTimers = new Map<Id, ReturnType<typeof setTimeout>>();

/** True while a project or environment save is waiting on its debounce timer. */
export function hasPendingWrites(): boolean {
  return saveTimers.size > 0 || envSaveTimers.size > 0;
}

function reportError(prefix: string, err: unknown): void {
  useUi.getState().toast('error', `${prefix}: ${errorText(err)}`);
}

export function newRequest(name = 'New Request'): RequestDefinition {
  return {
    kind: 'request',
    id: newId(),
    name,
    method: 'GET',
    url: '',
    params: [],
    headers: [],
    auth: { type: 'none' },
    body: { type: 'none' },
  };
}

export const useWorkspace = create<WorkspaceState>()((set, get) => {
  const findProject = (id: Id): Project | undefined => get().projects.find((p) => p.id === id);

  /**
   * Applies changes to one or more projects in a single store update (so subscribers never see
   * a half-done move) and schedules an autosave for each.
   */
  const commitAll = (changes: Map<Id, (p: Project) => Project>, dirtyIds: Id[] = []): void => {
    const now = new Date().toISOString();
    set((s) => ({
      projects: s.projects.map((p) => {
        const fn = changes.get(p.id);
        return fn ? { ...fn(p), updatedAt: now } : p;
      }),
      dirty: dirtyIds.length
        ? { ...s.dirty, ...Object.fromEntries(dirtyIds.map((id) => [id, true])) }
        : s.dirty,
    }));
    for (const projectId of changes.keys()) {
      clearTimeout(saveTimers.get(projectId));
      saveTimers.set(
        projectId,
        setTimeout(() => void save(projectId), AUTOSAVE_DELAY_MS),
      );
    }
  };

  const commit = (projectId: Id, fn: (p: Project) => Project, dirtyIds: Id[] = []): void => {
    commitAll(new Map([[projectId, fn]]), dirtyIds);
  };

  /** Writes the project now; false (with an error toast) if that failed. */
  const save = async (projectId: Id): Promise<boolean> => {
    clearTimeout(saveTimers.get(projectId));
    saveTimers.delete(projectId);
    const project = findProject(projectId);
    if (!project) return false;
    try {
      await api().workspace.save(project);
      const saved: Id[] = [];
      forEachRequest(project.items, (r) => saved.push(r.id));
      // Only clear flags if nothing changed while saving.
      if (findProject(projectId) === project) {
        const savedIds = new Set(saved);
        set((s) => ({
          dirty: Object.fromEntries(Object.entries(s.dirty).filter(([id]) => !savedIds.has(id))),
        }));
      }
      return true;
    } catch (err) {
      reportError('Could not save project', err);
      return false;
    }
  };

  return {
    loaded: false,
    projects: [],
    environments: [],
    settings: DEFAULT_SETTINGS,
    dirty: {},

    async load() {
      try {
        const [projects, environments, settings] = await Promise.all([
          api().workspace.list(),
          api().env.list(),
          api().settings.get(),
        ]);
        set({ projects, environments, settings, loaded: true });
        if (!settings.secretsEncrypted) {
          useUi
            .getState()
            .toast(
              'warning',
              'No system keyring found: secrets are stored unencrypted on this device.',
            );
        }
      } catch (err) {
        set({ loaded: true });
        reportError('Could not load workspace', err);
      }
    },

    async refresh() {
      const [projects, environments] = await Promise.all([
        api().workspace.list(),
        api().env.list(),
      ]);
      set({ projects, environments });
    },

    async createProject(name) {
      const now = new Date().toISOString();
      const project: Project = {
        id: newId(),
        name,
        variables: [],
        items: [],
        createdAt: now,
        updatedAt: now,
      };
      set((s) => ({ projects: [...s.projects, project] }));
      await save(project.id);
      return project;
    },

    createFolder(projectId, parentId, name) {
      const folder: Folder = { kind: 'folder', id: newId(), name, items: [] };
      commit(projectId, (p) => ({ ...p, items: insertItem(p.items, parentId, folder) }));
      return folder;
    },

    createRequest(projectId, parentId, name) {
      const request = newRequest(name);
      commit(projectId, (p) => ({ ...p, items: insertItem(p.items, parentId, request) }));
      return request;
    },

    rename(projectId, itemId, name) {
      const trimmed = name.trim();
      if (!trimmed) return;
      commit(projectId, (p) =>
        itemId === null
          ? { ...p, name: trimmed }
          : { ...p, items: updateItem(p.items, itemId, (i) => ({ ...i, name: trimmed })) },
      );
    },

    async duplicate(projectId, itemId) {
      const project = findProject(projectId);
      if (!project) return;
      if (itemId === null) {
        const copy = copyProject(project, new Date().toISOString());
        set((s) => ({ projects: [...s.projects, copy] }));
        await save(copy.id);
        return;
      }
      const item = findItem(project.items, itemId);
      const parentId = findParentId(project.items, itemId);
      if (!item || parentId === undefined) return;
      const [clone = item] = copyItems([item]).items;
      const copy: TreeItem = { ...clone, name: `${item.name} (copy)` };
      commit(projectId, (p) => ({ ...p, items: insertItem(p.items, parentId, copy, itemId) }));
    },

    async remove(projectId, itemId) {
      // Deleting a request deletes its response history, once the delete itself is on disk.
      const project = findProject(projectId);
      const item = itemId === null ? undefined : project && findItem(project.items, itemId);
      const requestIds: Id[] = [];
      if (item?.kind === 'request') requestIds.push(item.id);
      const within = itemId === null ? project?.items : item?.kind === 'folder' ? item.items : [];
      forEachRequest(within ?? [], (r) => requestIds.push(r.id));
      const deleteHistory = async (): Promise<void> => {
        if (requestIds.length === 0) return;
        try {
          await api().history.delete(requestIds);
        } catch (err) {
          reportError('Could not delete response history', err);
        }
      };
      if (itemId === null) {
        clearTimeout(saveTimers.get(projectId));
        saveTimers.delete(projectId);
        try {
          await api().workspace.delete(projectId);
          set((s) => ({ projects: s.projects.filter((p) => p.id !== projectId) }));
        } catch (err) {
          reportError('Could not delete project', err);
          return;
        }
        await deleteHistory();
        return;
      }
      commit(projectId, (p) => ({ ...p, items: removeItem(p.items, itemId) }));
      if (await save(projectId)) await deleteHistory();
    },

    move(fromProjectId, itemId, toProjectId, toParentId) {
      const from = findProject(fromProjectId);
      const item = from && findItem(from.items, itemId);
      if (!item) return;
      // A folder cannot move into itself or its own descendants.
      if (
        fromProjectId === toProjectId &&
        toParentId !== null &&
        isWithin(from.items, itemId, toParentId)
      )
        return;
      if (fromProjectId === toProjectId) {
        if (findParentId(from.items, itemId) === toParentId) return;
        commit(fromProjectId, (p) => ({
          ...p,
          items: insertItem(removeItem(p.items, itemId), toParentId, item),
        }));
        return;
      }
      commitAll(
        new Map([
          [fromProjectId, (p: Project) => ({ ...p, items: removeItem(p.items, itemId) })],
          [toProjectId, (p: Project) => ({ ...p, items: insertItem(p.items, toParentId, item) })],
        ]),
      );
    },

    updateRequest(projectId, requestId, fn) {
      commit(
        projectId,
        (p) => ({
          ...p,
          items: updateItem(p.items, requestId, (i) => (i.kind === 'request' ? fn(i) : i)),
        }),
        [requestId],
      );
    },

    updateProject(projectId, fn) {
      commit(projectId, fn);
    },

    async flush(projectId) {
      const ids = projectId ? [projectId] : [...saveTimers.keys()];
      const envs = projectId ? [] : get().environments.filter((e) => envSaveTimers.has(e.id));
      await Promise.all([
        ...ids.filter((id) => saveTimers.has(id)).map(save),
        ...envs.map((e) => get().saveEnvironment(e)),
      ]);
    },

    async saveEnvironment(env, debounce = false) {
      set((s) => ({
        environments: s.environments.some((e) => e.id === env.id)
          ? s.environments.map((e) => (e.id === env.id ? env : e))
          : [...s.environments, env],
      }));
      const write = async (): Promise<void> => {
        envSaveTimers.delete(env.id);
        const latest = get().environments.find((e) => e.id === env.id);
        if (!latest) return;
        try {
          await api().env.save(latest);
        } catch (err) {
          reportError('Could not save environment', err);
        }
      };
      clearTimeout(envSaveTimers.get(env.id));
      if (debounce)
        envSaveTimers.set(
          env.id,
          setTimeout(() => void write(), AUTOSAVE_DELAY_MS),
        );
      else await write();
    },

    async deleteEnvironment(id) {
      clearTimeout(envSaveTimers.get(id));
      envSaveTimers.delete(id);
      try {
        await api().env.delete(id);
        set((s) => ({ environments: s.environments.filter((e) => e.id !== id) }));
        if (get().settings.activeEnvironmentId === id)
          await get().updateSettings({ activeEnvironmentId: null });
      } catch (err) {
        reportError('Could not delete environment', err);
      }
    },

    async updateSettings(patch) {
      // Optimistic: the response is not applied, so overlapping updates cannot go stale.
      set((s) => ({ settings: { ...s.settings, ...patch } }));
      try {
        await api().settings.update(patch);
      } catch (err) {
        reportError('Could not save settings', err);
      }
    },
  };
});
