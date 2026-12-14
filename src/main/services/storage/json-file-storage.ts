import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ID_PATTERN } from '../../../shared/constants';
import {
  DEFAULT_SETTINGS,
  type Environment,
  type Id,
  type Project,
  type Settings,
  type TreeItem,
  type Variable,
} from '../../../shared/models';
import { environmentSchema, projectSchema, settingsSchema } from '../../../shared/schemas';
import type { SecretCipher } from '../secrets/types';
import { CURRENT_SCHEMA_VERSION, type FileKind, migrate } from './migrations';
import type {
  EnvironmentRepository,
  SettingsRepository,
  StorageProvider,
  WorkspaceRepository,
} from './types';

type StoredSecret = { $enc: string } | { $plain: string };

/**
 * v1 storage (architecture.md §4): one JSON file per project plus `environments.json` and
 * `settings.json`, each with a `schemaVersion`. Writes are atomic (temp file + rename).
 * Secret variable values and bearer tokens are stored as `{ "$enc": base64 }`, or as
 * `{ "$plain": value }` when the OS has no keyring.
 */
export class JsonFileStorage
  implements StorageProvider, WorkspaceRepository, EnvironmentRepository, SettingsRepository
{
  readonly workspace: WorkspaceRepository = this;
  readonly environments: EnvironmentRepository = this;
  readonly settings: SettingsRepository = this;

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

  private projectPath(id: Id): string {
    // Defence in depth: ids are validated at the IPC boundary too.
    if (!ID_PATTERN.test(id)) throw new Error(`Invalid project id: ${id}`);
    return join(this.projectsDir, `${id}.json`);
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
    return projectSchema.parse(
      isRecord(raw)
        ? {
            ...raw,
            variables: await this.unsealVariables(raw.variables),
            items: await this.unsealItems(raw.items),
          }
        : raw,
    );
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
    const parsed = settingsSchema.safeParse({
      ...DEFAULT_SETTINGS,
      ...(isRecord(stored) ? stored : {}),
    });
    if (!parsed.success)
      console.error('Invalid settings file, using defaults:', parsed.error.message);
    return { ...(parsed.success ? parsed.data : DEFAULT_SETTINGS), secretsEncrypted };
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

  /** Mirror of `sealItems` on raw parsed JSON: bearer tokens only, recursing into folders. */
  private async unsealItems(raw: unknown): Promise<unknown> {
    if (!Array.isArray(raw)) return raw;
    return Promise.all(
      raw.map(async (item: unknown) => {
        if (!isRecord(item)) return item;
        if (item.kind === 'folder') return { ...item, items: await this.unsealItems(item.items) };
        const auth = item.auth;
        if (isRecord(auth) && auth.type === 'bearer') {
          return { ...item, auth: { ...auth, token: await this.unsealValue(auth.token) } };
        }
        return item;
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
        if (item.auth.type === 'bearer') {
          return { ...item, auth: { ...item.auth, token: await this.seal(item.auth.token) } };
        }
        return item;
      }),
    );
  }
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
