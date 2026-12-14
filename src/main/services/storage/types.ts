import type { Environment, Id, Project, Settings } from '../../../shared/models';

export interface WorkspaceRepository {
  /** Every project with its full tree. */
  listProjects(): Promise<Project[]>;
  /** Throws if the project does not exist. */
  getProject(id: Id): Promise<Project>;
  saveProject(project: Project): Promise<void>;
  deleteProject(id: Id): Promise<void>;
}

export interface EnvironmentRepository {
  listEnvironments(): Promise<Environment[]>;
  saveEnvironment(environment: Environment): Promise<void>;
  deleteEnvironment(id: Id): Promise<void>;
}

export interface SettingsRepository {
  getSettings(): Promise<Settings>;
  /** Merges the patch into the stored settings and returns the result. */
  updateSettings(patch: Partial<Settings>): Promise<Settings>;
}

/** The storage seam: swap the implementation in `compose()` (architecture.md §3–4). */
export interface StorageProvider {
  workspace: WorkspaceRepository;
  environments: EnvironmentRepository;
  settings: SettingsRepository;
}
