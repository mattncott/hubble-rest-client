import { MAX_HISTORY_ENTRIES } from '../../src/shared/constants';
import { findRequest } from '../../src/shared/tree';
import {
  DEFAULT_SETTINGS,
  type Environment,
  type HistoryEntry,
  type HistorySummary,
  type Id,
  type Project,
  type Settings,
} from '../../src/shared/models';
import {
  environmentSchema,
  historyEntrySchema,
  historySummarySchema,
  projectSchema,
  settingsSchema,
} from '../../src/shared/schemas';
import type {
  CookieRepository,
  EnvironmentRepository,
  HistoryRepository,
  SettingsRepository,
  StorageProvider,
  StoredCookie,
  WorkspaceRepository,
} from '../../src/main/services/storage/types';

/**
 * `StorageProvider` held in memory. It validates like JsonFileStorage and hands out copies,
 * so callers cannot change stored data by mutating what they read.
 */
export class InMemoryStorage
  implements
    StorageProvider,
    WorkspaceRepository,
    EnvironmentRepository,
    SettingsRepository,
    HistoryRepository,
    CookieRepository
{
  readonly workspace: WorkspaceRepository = this;
  readonly environments: EnvironmentRepository = this;
  readonly settings: SettingsRepository = this;
  readonly history: HistoryRepository = this;
  readonly cookies: CookieRepository = this;

  private readonly projects = new Map<Id, Project>();
  private envs: Environment[] = [];
  private stored: Settings = DEFAULT_SETTINGS;
  private readonly entries = new Map<Id, HistoryEntry[]>();
  private jar: StoredCookie[] = [];

  listProjects(): Promise<Project[]> {
    const all = [...this.projects.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return Promise.resolve(structuredClone(all));
  }

  getProject(id: Id): Promise<Project> {
    const project = this.projects.get(id);
    return project
      ? Promise.resolve(structuredClone(project))
      : Promise.reject(new Error(`Project not found: ${id}`));
  }

  saveProject(project: Project): Promise<void> {
    return this.run(() => {
      const valid = projectSchema.parse(project);
      this.projects.set(valid.id, structuredClone(valid));
    });
  }

  hasRequest(projectId: Id, requestId: Id): Promise<boolean> {
    const project = this.projects.get(projectId);
    return Promise.resolve(
      project !== undefined && findRequest(project.items, requestId) !== undefined,
    );
  }

  deleteProject(id: Id): Promise<void> {
    this.projects.delete(id);
    return Promise.resolve();
  }

  listEnvironments(): Promise<Environment[]> {
    return Promise.resolve(structuredClone(this.envs));
  }

  saveEnvironment(environment: Environment): Promise<void> {
    return this.run(() => {
      const valid = structuredClone(environmentSchema.parse(environment));
      const index = this.envs.findIndex((e) => e.id === valid.id);
      this.envs = index === -1 ? [...this.envs, valid] : this.envs.with(index, valid);
    });
  }

  deleteEnvironment(id: Id): Promise<void> {
    this.envs = this.envs.filter((e) => e.id !== id);
    return Promise.resolve();
  }

  getSettings(): Promise<Settings> {
    return Promise.resolve(structuredClone(this.stored));
  }

  updateSettings(patch: Partial<Settings>): Promise<Settings> {
    return this.run(() => {
      this.stored = settingsSchema.parse({ ...this.stored, ...patch });
      return structuredClone(this.stored);
    });
  }

  listHistory(requestId: Id): Promise<HistorySummary[]> {
    return Promise.resolve(historySummarySchema.array().parse(this.entries.get(requestId) ?? []));
  }

  getHistoryEntry(requestId: Id, entryId: Id): Promise<HistoryEntry | null> {
    const entry = this.entries.get(requestId)?.find((e) => e.id === entryId);
    return Promise.resolve(entry ? structuredClone(entry) : null);
  }

  addHistory(requestId: Id, entry: HistoryEntry): Promise<void> {
    return this.run(() => {
      const valid = structuredClone(historyEntrySchema.parse(entry));
      const list = [valid, ...(this.entries.get(requestId) ?? [])];
      this.entries.set(requestId, list.slice(0, MAX_HISTORY_ENTRIES));
    });
  }

  deleteHistory(requestIds: Id[] | null): Promise<void> {
    if (requestIds === null) this.entries.clear();
    else for (const id of requestIds) this.entries.delete(id);
    return Promise.resolve();
  }

  loadCookies(): Promise<StoredCookie[]> {
    return Promise.resolve(structuredClone(this.jar));
  }

  discardCookies(): Promise<void> {
    this.jar = [];
    return Promise.resolve();
  }

  saveCookies(cookies: StoredCookie[]): Promise<void> {
    this.jar = structuredClone(cookies);
    return Promise.resolve();
  }

  /** Turns a synchronous validation error into a rejection, like an async implementation. */
  private run<T>(fn: () => T): Promise<T> {
    try {
      return Promise.resolve(fn());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
