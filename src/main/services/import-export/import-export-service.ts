import { mapRequestText, responseTags } from '../../../shared/inline';
import type { ImportConflictMode, ImportInspection } from '../../../shared/ipc-contract';
import {
  SECRET_AUTH_FIELDS,
  type Body,
  type Environment,
  type Id,
  type ImportKind,
  type ImportSummary,
  type Project,
  type RequestDefinition,
  type TreeItem,
  type Variable,
} from '../../../shared/models';
import {
  copyProject,
  countRequests,
  findRequest,
  forEachRequest,
  newId,
  remapSources,
  requestIdMap,
} from '../../../shared/tree';
import { VARIABLE_PATTERN } from '../../../shared/variables';
import type { StorageProvider } from '../storage/types';
import type { TelemetryService } from '../telemetry/types';
import { buildHubbleExport, isHubbleExport, parseHubbleExport } from './hubble';
import {
  convertBody,
  exportCollection,
  exportEnvironment,
  importCollection,
  importEnvironment,
  isPostmanCollection,
  isPostmanEnvironment,
} from './postman';
import { addWarning, type Warnings } from './warnings';

export const FILE_PATHS_CLEARED = 'File paths were cleared; pick the files again';
export const FROM_RESPONSE_IMPORTED =
  'From-response variables and requests (send other requests automatically)';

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

    // Copies get new request ids: from-response variables anywhere in the import follow them.
    const ids = new Map<Id, Id>();
    const prepared = parsed.projects.map((project) => {
      if (!(copy && existingProjects.has(project.id))) return { ...project, updatedAt: now };
      const copied = copyProject(project, now);
      for (const [from, to] of requestIdMap(project.items, copied.items)) ids.set(from, to);
      return copied;
    });
    for (const project of prepared) {
      const toSave = { ...project, variables: remapSources(project.variables, ids) };
      await this.storage.workspace.saveProject(toSave);
      // A replaced project's requests that are gone take their response history with them.
      const replaced = projects.find((p) => p.id === toSave.id);
      if (replaced) {
        const kept = new Set<Id>();
        forEachRequest(toSave.items, (r) => kept.add(r.id));
        const gone: Id[] = [];
        forEachRequest(replaced.items, (r) => {
          if (!kept.has(r.id)) gone.push(r.id);
        });
        if (gone.length > 0) await this.storage.history.deleteHistory(gone);
      }
    }
    for (const env of parsed.environments) {
      const renamed =
        copy && existingEnvironments.has(env.id)
          ? { ...env, id: newId(), name: `${env.name} (copy)` }
          : env;
      await this.storage.environments.saveEnvironment({
        ...renamed,
        variables: remapSources(renamed.variables, ids),
      });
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
      (includeSecrets ? projects : projects.map(redactProject)).map(
        (p) => stripFilePaths(p).project,
      ),
      includeSecrets ? environments : environments.map(redactEnvironment),
      this.appVersion,
    );
    const name = projectId === null ? 'hubble-export' : safeFileName(projects[0]?.name ?? '');
    return { fileName: `${name}.hubble.json`, content: json(data) };
  }

  /**
   * One collection per project plus one environment file per environment, and what could not
   * be converted (dynamic variables without a Postman equivalent).
   */
  async exportPostman(
    includeSecrets: boolean,
  ): Promise<{ files: ExportFile[]; warnings: Warnings }> {
    const [projects, environments] = await this.loadAll();
    const names = new Set<string>();
    const unique = (base: string, suffix: string): string => {
      let name = `${base}${suffix}`;
      for (let i = 2; names.has(name.toLowerCase()); i++) name = `${base} (${i})${suffix}`;
      names.add(name.toLowerCase());
      return name;
    };
    const warnings: Warnings = {};
    this.telemetry.track('export', { kind: 'postman' });
    const files = [
      ...projects.map((p) => ({
        fileName: unique(safeFileName(p.name), '.postman_collection.json'),
        content: json(
          exportCollection(stripFilePaths(includeSecrets ? p : redactProject(p)).project, warnings),
        ),
      })),
      ...environments.map((e) => ({
        fileName: unique(safeFileName(e.name), '.postman_environment.json'),
        content: json(exportEnvironment(includeSecrets ? e : redactEnvironment(e), warnings)),
      })),
    ];
    return { files, warnings };
  }

  private loadAll(): Promise<[Project[], Environment[]]> {
    return Promise.all([
      this.storage.workspace.listProjects(),
      this.storage.environments.listEnvironments(),
    ]);
  }
}

/** Every file path is cleared on import and export: paths are machine-specific and leak the username. */
export function parseImport(text: string): ParsedImport {
  const parsed = parseFile(text);
  const projects = parsed.projects.map((p) => {
    const { project, cleared } = stripFilePaths(p);
    for (const name of cleared) addWarning(parsed.warnings, FILE_PATHS_CLEARED, name);
    return project;
  });
  // Imported variables can make a send send other requests: say which, so it is not a surprise.
  const requestName = (id: Id): string =>
    projects.map((p) => findRequest(p.items, id)).find(Boolean)?.name ??
    'a request not in this file';
  const warn = (subject: string, sourceIds: Id[]): void => {
    for (const id of new Set(sourceIds)) {
      addWarning(parsed.warnings, FROM_RESPONSE_IMPORTED, `${subject} → ${requestName(id)}`);
    }
  };
  for (const owner of [...projects, ...parsed.environments]) {
    for (const v of owner.variables) {
      const sources = v.source ? [v.source] : responseTags(v.value);
      warn(
        `${owner.name}: ${v.key}`,
        sources.flatMap((s) => (s.kind === 'response' ? [s.requestId] : [])),
      );
    }
  }
  for (const project of projects) {
    forEachRequest(project.items, (r) => {
      const ids: Id[] = [];
      mapRequestText(
        r,
        (text) => {
          ids.push(...responseTags(text).map((s) => s.requestId));
          return text;
        },
        true,
      );
      warn(`${project.name}: ${r.name}`, ids);
    });
  }
  return { ...parsed, projects };
}

/**
 * Blanks multipart file fields and binary body paths. `cleared` names requests that had one.
 * A Postman body kept as unsupported (phase 1 imports) is converted again now that more types
 * are supported; if it still is not, every `src` path inside it is blanked.
 */
export function stripFilePaths(project: Project): { project: Project; cleared: string[] } {
  const cleared: string[] = [];
  const stripBody = (r: RequestDefinition): Body => {
    let { body } = r;
    if (body.type === 'unsupported') {
      body = convertBody(body.original, r.headers, r.name, {});
      if (body.type === 'unsupported') {
        const { original, removed } = stripSrc(body.original);
        if (removed) cleared.push(r.name);
        return { type: 'unsupported', original };
      }
    }
    if (body.type === 'binary' && body.filePath !== '') {
      cleared.push(r.name);
      return { type: 'binary', filePath: '' };
    }
    if (body.type === 'multipart' && body.fields.some((f) => f.kind === 'file' && f.value !== '')) {
      cleared.push(r.name);
      return {
        type: 'multipart',
        fields: body.fields.map((f) => (f.kind === 'file' ? { ...f, value: '' } : f)),
      };
    }
    return body;
  };
  const strip = (items: TreeItem[]): TreeItem[] =>
    items.map((item) =>
      item.kind === 'folder'
        ? { ...item, items: strip(item.items) }
        : { ...item, body: stripBody(item) },
    );
  return { project: { ...project, items: strip(project.items) }, cleared };
}

/** Blanks every non-empty `src` (Postman file paths) anywhere in an unknown JSON value. */
function stripSrc(value: unknown): { original: unknown; removed: boolean } {
  let removed = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== 'object' || v === null) return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, inner]) => {
        if (k === 'src' && inner !== '' && inner !== null && inner !== undefined) {
          removed = true;
          return [k, ''];
        }
        return [k, walk(inner)];
      }),
    );
  };
  const original = walk(value);
  return { original, removed };
}

function parseFile(text: string): ParsedImport {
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
    const auth: Record<string, unknown> = { ...item.auth };
    for (const field of SECRET_AUTH_FIELDS[item.auth.type]) {
      // A value that is just `{{var}}` is a reference, not a secret: keep it.
      const value = auth[field];
      if (typeof value === 'string' && !ONLY_VARIABLE.test(value.trim())) auth[field] = '';
    }
    return { ...item, auth: auth as RequestDefinition['auth'] };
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
