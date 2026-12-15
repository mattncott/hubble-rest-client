import type {
  Environment,
  HistoryEntry,
  HistorySummary,
  Id,
  Project,
  Settings,
} from '../../../shared/models';

export interface WorkspaceRepository {
  /** Every project with its full tree. */
  listProjects(): Promise<Project[]>;
  /** Throws if the project does not exist. */
  getProject(id: Id): Promise<Project>;
  saveProject(project: Project): Promise<void>;
  deleteProject(id: Id): Promise<void>;
  /** Whether the saved project holds this request (cheap: secrets are not decrypted). */
  hasRequest(projectId: Id, requestId: Id): Promise<boolean>;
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

export interface HistoryRepository {
  /** Newest first, without headers and bodies; empty when the request has no history. */
  listHistory(requestId: Id): Promise<HistorySummary[]>;
  /** One full entry (body unsealed), or null when there is no such entry. */
  getHistoryEntry(requestId: Id, entryId: Id): Promise<HistoryEntry | null>;
  /** Prepends the entry and keeps the newest MAX_HISTORY_ENTRIES. */
  addHistory(requestId: Id, entry: HistoryEntry): Promise<void>;
  /** Deletes the history of these requests, or all history when null. */
  deleteHistory(requestIds: Id[] | null): Promise<void>;
}

/** A cookie as its library serialises it; storage only seals its `value`. */
export type StoredCookie = Record<string, unknown>;

export interface CookieRepository {
  loadCookies(): Promise<StoredCookie[]>;
  saveCookies(cookies: StoredCookie[]): Promise<void>;
  /** Moves the stored jar aside (kept for recovery) so a fresh one can be saved. */
  discardCookies(): Promise<void>;
}

/** The storage seam: swap the implementation in `compose()` (architecture.md §3–4). */
export interface StorageProvider {
  workspace: WorkspaceRepository;
  environments: EnvironmentRepository;
  settings: SettingsRepository;
  history: HistoryRepository;
  cookies: CookieRepository;
}
