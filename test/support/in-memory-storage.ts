import {
  DEFAULT_SETTINGS,
  type Environment,
  type Id,
  type Project,
  type Settings,
} from '../../src/shared/models';
import { environmentSchema, projectSchema, settingsSchema } from '../../src/shared/schemas';
import type {
  EnvironmentRepository,
  SettingsRepository,
  StorageProvider,
  WorkspaceRepository,
} from '../../src/main/services/storage/types';

/**
 * `StorageProvider` held in memory. It validates like JsonFileStorage and hands out copies,
 * so callers cannot change stored data by mutating what they read.
 */
export class InMemoryStorage
  implements StorageProvider, WorkspaceRepository, EnvironmentRepository, SettingsRepository
{
  readonly workspace: WorkspaceRepository = this;
  readonly environments: EnvironmentRepository = this;
  readonly settings: SettingsRepository = this;

  private readonly projects = new Map<Id, Project>();
  private envs: Environment[] = [];
  private stored: Settings = DEFAULT_SETTINGS;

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

  /** Turns a synchronous validation error into a rejection, like an async implementation. */
  private run<T>(fn: () => T): Promise<T> {
    try {
      return Promise.resolve(fn());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
