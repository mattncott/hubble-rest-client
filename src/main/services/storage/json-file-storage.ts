import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ID_PATTERN, MAX_HISTORY_ENTRIES } from '../../../shared/constants';
import {
  DEFAULT_SETTINGS,
  SECRET_AUTH_FIELDS,
  type Auth,
  type Environment,
  type HistoryEntry,
  type HistorySummary,
  type Id,
  type Project,
  type Settings,
  type TreeItem,
  type Variable,
} from '../../../shared/models';
import {
  environmentSchema,
  historyEntrySchema,
  historySummarySchema,
  projectSchema,
  settingsSchema,
  settingsShape,
} from '../../../shared/schemas';
import { upgradeBody } from '../import-export/postman';
import type { SecretCipher } from '../secrets/types';
import { CURRENT_SCHEMA_VERSION, type FileKind, migrate } from './migrations';
import type {
  CookieRepository,
  EnvironmentRepository,
  HistoryRepository,
  SettingsRepository,
  StorageProvider,
  StoredCookie,
  WorkspaceRepository,
} from './types';

type StoredSecret = { $enc: string } | { $plain: string };

/**
 * v1 storage (architecture.md §4): one JSON file per project plus `environments.json` and
 * `settings.json`, `cookies.json` and `history/<requestId>.json`, each with a `schemaVersion`.
 * Writes are atomic (temp file + rename). Secret variable values, auth credentials
 * (SECRET_AUTH_FIELDS), cookie values and history response bodies are stored as `{ "$enc": base64 }`, or as
 * `{ "$plain": value }` when the OS has no keyring.
 */
export class JsonFileStorage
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

  // ponytail: one queue for every file op; per-file queues if writes ever become a bottleneck.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly cipher: SecretCipher,
  ) {}

  // ── Workspace ─────────────────────────────────────────────────────────

  listProjects(): Promise<Project[]> {
    return this.exclusive(async () => {
      let names: string[];
      try {
        names = await readdir(this.projectsDir);
      } catch (err) {
        if (isNotFound(err)) return [];
        throw err;
      }
      const projects: Project[] = [];
      for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
        try {
          projects.push(await this.readProject(join(this.projectsDir, name)));
        } catch (err) {
          // Leave the file untouched so nothing is lost; it is simply not shown.
          console.error(`Skipping unreadable project file ${name}:`, err);
        }
      }
      return projects.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }

  getProject(id: Id): Promise<Project> {
    return this.exclusive(() => this.readProject(this.projectPath(id)));
  }

  saveProject(project: Project): Promise<void> {
    const valid = projectSchema.parse(project);
    return this.exclusive(async () =>
      this.writeJson(this.projectPath(valid.id), {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        project: {
          ...valid,
          variables: await this.sealVariables(valid.variables),
          items: await this.sealItems(valid.items),
        },
      }),
    );
  }

  hasRequest(projectId: Id, requestId: Id): Promise<boolean> {
    return this.exclusive(async () => {
      const doc = await this.readDoc(this.projectPath(projectId), 'project').catch(() => null);
      const raw = isRecord(doc?.project) ? doc.project.items : undefined;
      const has = (items: unknown): boolean =>
        Array.isArray(items) &&
        items.some(
          (i: unknown) =>
            isRecord(i) &&
            (i.kind === 'folder' ? has(i.items) : i.kind === 'request' && i.id === requestId),
        );
      return has(raw);
    });
  }

  deleteProject(id: Id): Promise<void> {
    return this.exclusive(() => rm(this.projectPath(id), { force: true }));
  }

  // ── Environments ──────────────────────────────────────────────────────

  listEnvironments(): Promise<Environment[]> {
    return this.exclusive(() => this.readEnvironments());
  }

  saveEnvironment(environment: Environment): Promise<void> {
    const valid = environmentSchema.parse(environment);
    return this.exclusive(async () => {
      const all = await this.readEnvironments();
      const index = all.findIndex((e) => e.id === valid.id);
      if (index === -1) all.push(valid);
      else all[index] = valid;
      await this.writeEnvironments(all);
    });
  }

  deleteEnvironment(id: Id): Promise<void> {
    return this.exclusive(async () => {
      const all = await this.readEnvironments();
      await this.writeEnvironments(all.filter((e) => e.id !== id));
    });
  }

  // ── Settings ──────────────────────────────────────────────────────────

  getSettings(): Promise<Settings> {
    return this.exclusive(() => this.readSettings());
  }

  updateSettings(patch: Partial<Settings>): Promise<Settings> {
    return this.exclusive(async () => {
      const next = settingsSchema.parse({ ...(await this.readSettings()), ...patch });
      await this.writeJson(this.settingsPath, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        settings: next,
      });
      return { ...next, secretsEncrypted: await this.cipher.isAvailable() };
    });
  }

  // ── History ───────────────────────────────────────────────────────────

  listHistory(requestId: Id): Promise<HistorySummary[]> {
    // The summary schema drops the sealed bodies: nothing is decrypted to list.
    return this.exclusive(() =>
      this.readHistory(requestId, (entries) =>
        Promise.resolve(historySummarySchema.array().parse(entries)),
      ),
    );
  }

  async getHistoryEntry(requestId: Id, entryId: Id): Promise<HistoryEntry | null> {
    const e = await this.exclusive(() =>
      this.readHistory(requestId, (entries) =>
        Promise.resolve(entries.find((x) => isRecord(x) && x.id === entryId)),
      ),
    );
    if (!isRecord(e)) return null;
    // Outside readHistory: one entry that cannot be unsealed or is invalid fails on its own,
    // and the file (with every other entry) is kept.
    return historyEntrySchema.parse({
      ...e,
      bodyText: await this.unsealValue(e.bodyText),
      ...('bodyBase64' in e ? { bodyBase64: await this.unsealValue(e.bodyBase64) } : {}),
    });
  }

  addHistory(requestId: Id, entry: HistoryEntry): Promise<void> {
    const valid = historyEntrySchema.parse(entry);
    const path = this.historyPath(requestId);
    return this.exclusive(async () => {
      // Response bodies can hold tokens and personal data: sealed like other secrets. Only the
      // new entry is sealed; the stored ones are kept as they are on disk (never unsealed here).
      const sealed = {
        ...valid,
        bodyText: await this.seal(valid.bodyText),
        ...(valid.bodyBase64 === undefined
          ? {}
          : { bodyBase64: await this.seal(valid.bodyBase64) }),
      };
      let stored: unknown[] = [];
      try {
        const raw = (await this.readDoc(path, 'history'))?.entries ?? [];
        if (!Array.isArray(raw)) throw new Error('history entries are not a list');
        stored = raw;
      } catch (err) {
        await this.moveAside(path, 'Unreadable history file, starting a new one:', err);
      }
      await this.writeJson(path, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        entries: [sealed, ...stored].slice(0, MAX_HISTORY_ENTRIES),
      });
    });
  }

  deleteHistory(requestIds: Id[] | null): Promise<void> {
    return this.exclusive(async () => {
      if (requestIds === null) {
        await rm(this.historyDir, { recursive: true, force: true });
        return;
      }
      for (const id of requestIds) await rm(this.historyPath(id), { force: true });
    });
  }

  // ── Cookies ───────────────────────────────────────────────────────────

  loadCookies(): Promise<StoredCookie[]> {
    return this.exclusive(async () => {
      const raw = (await this.readDoc(this.cookiesPath, 'cookies'))?.cookies;
      if (!Array.isArray(raw)) return [];
      return Promise.all(
        raw.filter(isRecord).map(async (c) => ({ ...c, value: await this.unsealValue(c.value) })),
      );
    });
  }

  saveCookies(cookies: StoredCookie[]): Promise<void> {
    return this.exclusive(async () =>
      this.writeJson(this.cookiesPath, {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        cookies: await Promise.all(
          cookies.map(async (c) =>
            typeof c.value === 'string' ? { ...c, value: await this.seal(c.value) } : c,
          ),
        ),
      }),
    );
  }

  discardCookies(): Promise<void> {
    return this.exclusive(() => this.moveAside(this.cookiesPath));
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private get projectsDir(): string {
    return join(this.dir, 'projects');
  }

  private get environmentsPath(): string {
    return join(this.dir, 'environments.json');
  }

  private get settingsPath(): string {
    return join(this.dir, 'settings.json');
  }

  private get cookiesPath(): string {
    return join(this.dir, 'cookies.json');
  }

  private get historyDir(): string {
    return join(this.dir, 'history');
  }

  private projectPath(id: Id): string {
    // Defence in depth: ids are validated at the IPC boundary too.
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid project id: ${id}`);
    return join(this.projectsDir, `${id}.json`);
  }

  private historyPath(id: Id): string {
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid request id: ${id}`);
    return join(this.historyDir, `${id}.json`);
  }

  /**
   * Hands the stored (still sealed) entries to `parse`. An unreadable file (bad JSON, not a list,
   * entries `parse` rejects) is moved aside: history starts over.
   */
  private async readHistory<T>(
    requestId: Id,
    parse: (entries: unknown[]) => Promise<T>,
  ): Promise<T> {
    const path = this.historyPath(requestId);
    try {
      const raw = (await this.readDoc(path, 'history'))?.entries ?? [];
      if (!Array.isArray(raw)) throw new Error('history entries are not a list');
      return await parse(raw);
    } catch (err) {
      await this.moveAside(path, 'Unreadable history file, starting a new one:', err);
      return parse([]);
    }
  }

  /** Renames a damaged data file to `<name>.<time>.bad` (kept for recovery). Missing is fine. */
  private async moveAside(path: string, reason?: string, err?: unknown): Promise<void> {
    if (reason) console.error(reason, err);
    try {
      await renameWithRetry(path, `${path}.${String(Date.now())}.bad`);
    } catch (renameErr) {
      if (!isNotFound(renameErr)) throw renameErr;
    }
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async readProject(path: string): Promise<Project> {
    const doc = await this.readDoc(path, 'project');
    if (!doc) throw new Error(`Project file not found: ${path}`);
    const raw = doc.project;
    const project = projectSchema.parse(
      isRecord(raw)
        ? {
            ...raw,
            variables: await this.unsealVariables(raw.variables),
            items: await this.unsealItems(raw.items),
          }
        : raw,
    );
    // Bodies older versions could not convert get the body types supported now (saved on the
    // next save of the project).
    const upgrade = (items: TreeItem[]): TreeItem[] =>
      items.map((i) =>
        i.kind === 'folder' ? { ...i, items: upgrade(i.items) } : { ...i, body: upgradeBody(i) },
      );
    return { ...project, items: upgrade(project.items) };
  }

  private async readEnvironments(): Promise<Environment[]> {
    const doc = await this.readDoc(this.environmentsPath, 'environments');
    if (!doc) return [];
    const raw = doc.environments;
    return environmentSchema
      .array()
      .parse(
        Array.isArray(raw)
          ? await Promise.all(
              raw.map(async (e: unknown) =>
                isRecord(e) ? { ...e, variables: await this.unsealVariables(e.variables) } : e,
              ),
            )
          : raw,
      );
  }

  private async writeEnvironments(environments: Environment[]): Promise<void> {
    await this.writeJson(this.environmentsPath, {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      environments: await Promise.all(
        environments.map(async (e) => ({ ...e, variables: await this.sealVariables(e.variables) })),
      ),
    });
  }

  private async readSettings(): Promise<Settings> {
    const secretsEncrypted = await this.cipher.isAvailable();
    let stored: unknown;
    try {
      stored = (await this.readDoc(this.settingsPath, 'settings'))?.settings;
    } catch (err) {
      console.error('Unreadable settings file, using defaults:', err);
    }
    // Checked field by field: one invalid value falls back to its default, not every setting.
    const merged: Record<string, unknown> = {
      ...DEFAULT_SETTINGS,
      ...(isRecord(stored) ? stored : {}),
    };
    const settings = Object.fromEntries(
      Object.entries(settingsShape.shape).map(([key, schema]) => {
        const parsed = schema.safeParse(merged[key]);
        if (parsed.success) return [key, parsed.data];
        console.error(`Invalid setting ${key}, using the default:`, parsed.error.message);
        return [key, DEFAULT_SETTINGS[key as keyof Settings]];
      }),
    ) as unknown as Settings;
    return { ...settings, secretsEncrypted };
  }

  /** Reads and migrates a data file (secrets still sealed). Returns null if it does not exist. */
  private async readDoc(path: string, kind: FileKind): Promise<Record<string, unknown> | null> {
    let text: string;
    try {
      text = await readFile(path, 'utf8');
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
    const doc: unknown = JSON.parse(text);
    if (!isRecord(doc)) throw new Error(`${kind} file is not a JSON object`);
    return migrate(doc, kind);
  }

  private async writeJson(path: string, data: unknown): Promise<void> {
    await mkdir(join(path, '..'), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      // fsync before the rename so a crash cannot leave a renamed but empty file.
      const fh = await open(tmp, 'w');
      try {
        await fh.writeFile(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
        await fh.sync();
      } finally {
        await fh.close();
      }
      await renameWithRetry(tmp, path);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }

  private async seal(value: string): Promise<StoredSecret> {
    return (await this.cipher.isAvailable())
      ? { $enc: await this.cipher.encrypt(value) }
      : { $plain: value };
  }

  /**
   * Turns a stored `{ $enc }` / `{ $plain }` back into a string. Only called for the known
   * secret locations, so user data with the same shape (e.g. imported bodies) is never touched.
   * Anything else (such as a hand-edited plain string) is returned unchanged for the schema to check.
   */
  private async unsealValue(value: unknown): Promise<unknown> {
    if (isRecord(value)) {
      if (typeof value.$plain === 'string') return value.$plain;
      if (typeof value.$enc === 'string') return this.cipher.decrypt(value.$enc);
    }
    return value;
  }

  /** Mirror of `sealVariables` on raw parsed JSON. */
  private async unsealVariables(raw: unknown): Promise<unknown> {
    if (!Array.isArray(raw)) return raw;
    return Promise.all(
      raw.map(async (v: unknown) =>
        isRecord(v) && v.secret === true ? { ...v, value: await this.unsealValue(v.value) } : v,
      ),
    );
  }

  /** Mirror of `sealItems` on raw parsed JSON: auth credentials only, recursing into folders. */
  private async unsealItems(raw: unknown): Promise<unknown> {
    if (!Array.isArray(raw)) return raw;
    return Promise.all(
      raw.map(async (item: unknown) => {
        if (!isRecord(item)) return item;
        if (item.kind === 'folder') return { ...item, items: await this.unsealItems(item.items) };
        return isRecord(item.auth)
          ? { ...item, auth: await mapSecrets(item.auth, (v) => this.unsealValue(v)) }
          : item;
      }),
    );
  }

  private sealVariables(variables: Variable[]): Promise<unknown[]> {
    return Promise.all(
      variables.map(async (v) => (v.secret ? { ...v, value: await this.seal(v.value) } : v)),
    );
  }

  private sealItems(items: TreeItem[]): Promise<unknown[]> {
    return Promise.all(
      items.map(async (item) => {
        if (item.kind === 'folder') return { ...item, items: await this.sealItems(item.items) };
        return { ...item, auth: await mapSecrets(item.auth, (v) => this.seal(String(v))) };
      }),
    );
  }
}

/** Applies `fn` to every credential field of an auth object (SECRET_AUTH_FIELDS). */
async function mapSecrets(
  auth: Record<string, unknown> | Auth,
  fn: (value: unknown) => Promise<unknown>,
): Promise<Record<string, unknown>> {
  const fields = SECRET_AUTH_FIELDS[auth.type as Auth['type']] as readonly string[] | undefined;
  const out: Record<string, unknown> = { ...auth };
  for (const field of fields ?? []) {
    if (field in out) out[field] = await fn(out[field]);
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNotFound(err: unknown): boolean {
  return isRecord(err) && err.code === 'ENOENT';
}

/** Windows can briefly lock the target (antivirus, indexer); retry a few times. */
async function renameWithRetry(from: string, to: string, attempts = 5): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = isRecord(err) ? err.code : undefined;
      if (i >= attempts || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50 * i));
    }
  }
}
