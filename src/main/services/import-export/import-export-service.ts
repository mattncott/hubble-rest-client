import type { ImportConflictMode, ImportInspection } from '../../../shared/ipc-contract';
import type {
  Environment,
  Id,
  ImportKind,
  ImportSummary,
  Project,
  TreeItem,
  Variable,
} from '../../../shared/models';
import { copyProject, countRequests, newId } from '../../../shared/tree';
import { VARIABLE_PATTERN } from '../../../shared/variables';
import type { StorageProvider } from '../storage/types';
import type { TelemetryService } from '../telemetry/types';
import { buildHubbleExport, isHubbleExport, parseHubbleExport } from './hubble';
import {
  exportCollection,
  exportEnvironment,
  importCollection,
  importEnvironment,
  isPostmanCollection,
  isPostmanEnvironment,
} from './postman';
import type { Warnings } from './warnings';

interface ParsedImport {
  kind: ImportKind;
  projects: Project[];
  environments: Environment[];
  warnings: Warnings;
}

export interface ExportFile {
  fileName: string;
  content: string;
}

/** Imports Hubble/Postman files into storage and builds export files from it. */
export class ImportExportService {
  constructor(
    private readonly storage: StorageProvider,
    private readonly appVersion: string,
    private readonly telemetry: TelemetryService,
  ) {}

  /** Detects the format and reports which existing items the import would collide with. */
  async inspect(text: string): Promise<ImportInspection> {
    const parsed = parseImport(text);
    const [projects, environments] = await this.loadAll();
    const projectIds = new Set(parsed.projects.map((p) => p.id));
    const environmentIds = new Set(parsed.environments.map((e) => e.id));
    return {
      kind: parsed.kind,
      conflicts: [
        ...projects.filter((p) => projectIds.has(p.id)).map((p) => p.name),
        ...environments.filter((e) => environmentIds.has(e.id)).map((e) => e.name),
      ],
    };
  }

  /** Saves everything in the file. Colliding ids are replaced or imported as copies. */
  async import(text: string, onConflict: ImportConflictMode): Promise<ImportSummary> {
    const parsed = parseImport(text);
    const [projects, environments] = await this.loadAll();
    const existingProjects = new Set(projects.map((p) => p.id));
    const existingEnvironments = new Set(environments.map((e) => e.id));
    const now = new Date().toISOString();
    const copy = onConflict === 'copy';

    for (const project of parsed.projects) {
      const toSave =
        copy && existingProjects.has(project.id)
          ? copyProject(project, now)
          : { ...project, updatedAt: now };
      await this.storage.workspace.saveProject(toSave);
    }
    for (const env of parsed.environments) {
      const toSave =
        copy && existingEnvironments.has(env.id)
          ? { ...env, id: newId(), name: `${env.name} (copy)` }
          : env;
      await this.storage.environments.saveEnvironment(toSave);
    }

    this.telemetry.track('import', { kind: parsed.kind });
    return {
      kind: parsed.kind,
      projects: parsed.projects.length,
      environments: parsed.environments.length,
      requests: parsed.projects.reduce((n, p) => n + countRequests(p.items), 0),
      warnings: parsed.warnings,
    };
  }

  /** One project (no environments) or everything when `projectId` is null. */
  async exportHubble(projectId: Id | null, includeSecrets: boolean): Promise<ExportFile> {
    const [projects, environments] =
      projectId === null
        ? await this.loadAll()
        : [[await this.storage.workspace.getProject(projectId)], []];
    this.telemetry.track('export', { kind: 'hubble' });
    const data = buildHubbleExport(
      includeSecrets ? projects : projects.map(redactProject),
      includeSecrets ? environments : environments.map(redactEnvironment),
      this.appVersion,
    );
    const name = projectId === null ? 'hubble-export' : safeFileName(projects[0]?.name ?? '');
    return { fileName: `${name}.hubble.json`, content: json(data) };
  }

  /** One collection per project plus one environment file per environment. */
  async exportPostman(includeSecrets: boolean): Promise<ExportFile[]> {
    const [projects, environments] = await this.loadAll();
    const names = new Set<string>();
    const unique = (base: string, suffix: string): string => {
      let name = `${base}${suffix}`;
      for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} (${i})${suffix}`;
      names.add(name.toLowerCase());
      return name;
    };
    this.telemetry.track('export', { kind: 'postman' });
    return [
      ...projects.map((p) => ({
        fileName: unique(safeFileName(p.name), '.postman_collection.json'),
        content: json(exportCollection(includeSecrets ? p : redactProject(p))),
      })),
      ...environments.map((e) => ({
        fileName: unique(safeFileName(e.name), '.postman_environment.json'),
        content: json(exportEnvironment(includeSecrets ? e : redactEnvironment(e))),
      })),
    ];
  }

  private loadAll(): Promise<[Project[], Environment[]]> {
    return Promise.all([
      this.storage.workspace.listProjects(),
      this.storage.environments.listEnvironments(),
    ]);
  }
}

export function parseImport(text: string): ParsedImport {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (typeof doc === 'object' && doc !== null && !Array.isArray(doc)) {
    const record = doc as Record<string, unknown>;
    if (isHubbleExport(record)) {
      const file = parseHubbleExport(record);
      return {
        kind: 'hubble',
        projects: file.projects,
        environments: file.environments,
        warnings: {},
      };
    }
    if (isPostmanCollection(record)) {
      const { project, warnings } = importCollection(record);
      return { kind: 'postman-collection', projects: [project], environments: [], warnings };
    }
    if (isPostmanEnvironment(record)) {
      return {
        kind: 'postman-environment',
        projects: [],
        environments: [importEnvironment(record)],
        warnings: {},
      };
    }
  }
  throw new Error(
    'Unrecognised file. Expected a Hubble export, a Postman collection (v2.0/v2.1) or a Postman environment.',
  );
}

// ── Secret redaction (exports exclude secrets unless asked) ─────────────

const ONLY_VARIABLE = new RegExp(`^${VARIABLE_PATTERN.source}$`);

function redactVariables(variables: Variable[]): Variable[] {
  return variables.map((v) => (v.secret ? { ...v, value: '' } : v));
}

function redactItems(items: TreeItem[]): TreeItem[] {
  return items.map((item) => {
    if (item.kind === 'folder') return { ...item, items: redactItems(item.items) };
    // A token that is just `{{var}}` is a reference, not a secret: keep it.
    if (item.auth.type === 'bearer' && !ONLY_VARIABLE.test(item.auth.token.trim())) {
      return { ...item, auth: { ...item.auth, token: '' } };
    }
    return item;
  });
}

export function redactProject(project: Project): Project {
  return {
    ...project,
    variables: redactVariables(project.variables),
    items: redactItems(project.items),
  };
}

export function redactEnvironment(env: Environment): Environment {
  return { ...env, variables: redactVariables(env.variables) };
}

/** Characters Windows forbids in file names, plus control characters. */
// eslint-disable-next-line no-control-regex
const UNSAFE_FILE_CHARS = /[<>:"/\\|?*\x00-\x1f]/g;

function safeFileName(name: string): string {
  return name.replace(UNSAFE_FILE_CHARS, '_').trim().slice(0, 100) || 'untitled';
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
