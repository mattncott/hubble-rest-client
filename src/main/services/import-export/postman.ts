/**
 * Postman Collection v2.0/v2.1 and Postman environment converters (data-model.md §5).
 * Pure functions: input is parsed JSON, output is Hubble models plus warnings.
 */
import { randomUUID } from 'node:crypto';
import { ID_PATTERN } from '../../../shared/constants';
import type {
  Auth,
  Body,
  Environment,
  KeyValue,
  Project,
  RequestDefinition,
  TreeItem,
  Variable,
} from '../../../shared/models';
import { buildQuery, splitUrl } from '../../../shared/url';
import { addWarning, type Warnings } from './warnings';

export const POSTMAN_SCHEMA_V21 =
  'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

type Json = Record<string, unknown>;

// ── Detection ───────────────────────────────────────────────────────────

export function isPostmanCollection(doc: Json): boolean {
  const info = asRecord(doc.info);
  return (
    Array.isArray(doc.item) &&
    typeof info?.schema === 'string' &&
    /collection\/v2\.[01]\.0/.test(info.schema)
  );
}

export function isPostmanEnvironment(doc: Json): boolean {
  return Array.isArray(doc.values) && typeof doc.name === 'string' && !('item' in doc);
}

// ── Import ──────────────────────────────────────────────────────────────

export interface CollectionImport {
  project: Project;
  warnings: Warnings;
}

export function importCollection(doc: Json, now = new Date().toISOString()): CollectionImport {
  const info = asRecord(doc.info) ?? {};
  const name = str(info.name) || 'Imported collection';
  const warnings: Warnings = {};

  if (Array.isArray(doc.event) && doc.event.length > 0)
    addWarning(warnings, 'Scripts dropped', name);
  const rootAuth = convertAuth(doc.auth, { type: 'none' }, name, warnings);

  const convertItems = (items: unknown, inherited: Auth): TreeItem[] =>
    asArray(items).flatMap((raw): TreeItem[] => {
      const item = asRecord(raw);
      if (!item) return [];
      const itemName = str(item.name) || 'Untitled';
      if (Array.isArray(item.event) && item.event.length > 0) {
        addWarning(warnings, 'Scripts dropped', itemName);
      }
      const auth = convertAuth(item.auth, inherited, itemName, warnings);
      if (Array.isArray(item.item)) {
        return [
          {
            kind: 'folder',
            id: idOr(item.id),
            name: itemName,
            items: convertItems(item.item, auth),
          },
        ];
      }
      if (item.request === undefined) return [];
      return [convertRequest(item, itemName, auth, warnings)];
    });

  return {
    project: {
      id: idOr(info._postman_id),
      name,
      variables: asArray(doc.variable).flatMap(convertVariable),
      items: convertItems(doc.item, rootAuth),
      createdAt: now,
      updatedAt: now,
    },
    warnings,
  };
}

export function importEnvironment(doc: Json): Environment {
  return {
    id: idOr(doc.id),
    name: str(doc.name) || 'Imported environment',
    variables: asArray(doc.values).flatMap(convertVariable),
  };
}

function convertRequest(
  item: Json,
  name: string,
  auth: Auth,
  warnings: Warnings,
): RequestDefinition {
  // v2 allows a bare URL string as the request.
  const req =
    typeof item.request === 'string' ? { url: item.request } : (asRecord(item.request) ?? {});
  const headers = convertHeaders(req.header);
  const { url, params } = convertUrl(req.url);
  const docs = describe(req.description) ?? describe(item.description);
  const own = req.auth === undefined ? auth : convertAuth(req.auth, auth, name, warnings);
  return {
    kind: 'request',
    id: idOr(item.id),
    name,
    method: (str(req.method) || 'GET').toUpperCase(),
    url,
    params,
    headers,
    auth: own,
    body: convertBody(req.body, headers, name, warnings),
    ...(docs ? { docs } : {}),
  };
}

function convertUrl(raw: unknown): { url: string; params: KeyValue[] } {
  if (typeof raw === 'string') return splitUrl(raw);
  const url = asRecord(raw);
  if (!url) return { url: '', params: [] };
  const query = Array.isArray(url.query) ? url.query.flatMap(convertKeyValue) : undefined;
  if (typeof url.raw === 'string') {
    const split = splitUrl(url.raw);
    return { url: split.url, params: query ?? split.params };
  }
  const protocol = str(url.protocol);
  const host = Array.isArray(url.host) ? url.host.map(String).join('.') : str(url.host);
  const path = Array.isArray(url.path) ? url.path.map(String).join('/') : str(url.path);
  const base = `${protocol ? `${protocol}://` : ''}${host}${path ? `/${path}` : ''}`;
  return { url: base, params: query ?? [] };
}

function convertHeaders(raw: unknown): KeyValue[] {
  if (typeof raw === 'string') {
    // v2.0 allows "Key: value\nKey2: value2".
    return raw
      .split(/\r?\n/)
      .filter((line) => line.includes(':'))
      .map((line) => {
        const i = line.indexOf(':');
        return { key: line.slice(0, i).trim(), value: line.slice(i + 1).trim(), enabled: true };
      });
  }
  return asArray(raw).flatMap(convertKeyValue);
}

function convertBody(raw: unknown, headers: KeyValue[], name: string, warnings: Warnings): Body {
  const body = asRecord(raw);
  if (!body || body.disabled === true || body.mode === undefined) return { type: 'none' };
  if (body.mode === 'raw') {
    const language = str(asRecord(asRecord(body.options)?.raw)?.language);
    const jsonHeader = headers.some(
      (h) => h.enabled && h.key.toLowerCase() === 'content-type' && h.value.includes('json'),
    );
    if (language === 'json' || (language === '' && jsonHeader)) {
      return { type: 'json', text: str(body.raw) };
    }
  }
  if (body.mode === 'urlencoded') {
    return { type: 'form-urlencoded', fields: asArray(body.urlencoded).flatMap(convertKeyValue) };
  }
  addWarning(warnings, `Unsupported body type (${str(body.mode) || 'unknown'})`, name);
  return { type: 'unsupported', original: raw };
}

/** `undefined` inherits from the parent; `noauth` clears; bearer is supported; the rest warn. */
function convertAuth(raw: unknown, inherited: Auth, name: string, warnings: Warnings): Auth {
  const auth = asRecord(raw);
  if (!auth) return inherited;
  const type = str(auth.type);
  if (type === 'inherit') return inherited;
  if (type === 'noauth' || type === '') return { type: 'none' };
  if (type === 'bearer') {
    const bearer = auth.bearer;
    // v2.1: [{ key: 'token', value }]; v2.0: { token }.
    const token = Array.isArray(bearer)
      ? str(
          asArray(bearer)
            .map(asRecord)
            .find((e) => e?.key === 'token')?.value,
        )
      : str(asRecord(bearer)?.token);
    return { type: 'bearer', token };
  }
  addWarning(warnings, `Unsupported auth (${type})`, name);
  return { type: 'none' };
}

function convertKeyValue(raw: unknown): KeyValue[] {
  const kv = asRecord(raw);
  if (!kv) return [];
  const description = describe(kv.description);
  return [
    {
      key: str(kv.key),
      value: str(kv.value),
      enabled: kv.disabled !== true,
      ...(description ? { description } : {}),
    },
  ];
}

function convertVariable(raw: unknown): Variable[] {
  const v = asRecord(raw);
  if (!v) return [];
  return [
    {
      key: str(v.key),
      value: str(v.value),
      secret: v.type === 'secret',
      enabled: v.enabled !== false && v.disabled !== true,
    },
  ];
}

// ── Export ──────────────────────────────────────────────────────────────

export function exportCollection(project: Project): Json {
  const exportItems = (items: TreeItem[]): Json[] =>
    items.map((item) =>
      item.kind === 'folder'
        ? { id: item.id, name: item.name, item: exportItems(item.items) }
        : { id: item.id, name: item.name, request: exportRequest(item) },
    );
  return {
    info: { _postman_id: project.id, name: project.name, schema: POSTMAN_SCHEMA_V21 },
    item: exportItems(project.items),
    variable: project.variables.map((v) => ({
      key: v.key,
      value: v.value,
      type: v.secret ? 'secret' : 'default',
      ...(v.enabled ? {} : { disabled: true }),
    })),
  };
}

export function exportEnvironment(env: Environment): Json {
  return {
    id: env.id,
    name: env.name,
    values: env.variables.map((v) => ({
      key: v.key,
      value: v.value,
      type: v.secret ? 'secret' : 'default',
      enabled: v.enabled,
    })),
    _postman_variable_scope: 'environment',
  };
}

function exportRequest(req: RequestDefinition): Json {
  return {
    method: req.method,
    header: req.headers.map(exportKeyValue),
    url: exportUrl(req.url, req.params),
    auth:
      req.auth.type === 'bearer'
        ? { type: 'bearer', bearer: [{ key: 'token', value: req.auth.token, type: 'string' }] }
        : { type: 'noauth' },
    ...exportBody(req.body),
    ...(req.docs ? { description: req.docs } : {}),
  };
}

function exportBody(body: Body): Json {
  switch (body.type) {
    case 'none':
      return {};
    case 'json':
      return { body: { mode: 'raw', raw: body.text, options: { raw: { language: 'json' } } } };
    case 'form-urlencoded':
      return { body: { mode: 'urlencoded', urlencoded: body.fields.map(exportKeyValue) } };
    case 'unsupported':
      return { body: body.original };
  }
}

function exportUrl(url: string, params: KeyValue[]): Json {
  const query = buildQuery(params);
  const match = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(url);
  const rest = match?.[2] ?? url;
  const slash = rest.indexOf('/');
  const host = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? [] : rest.slice(slash + 1).split('/');
  return {
    raw: query ? `${url}?${query}` : url,
    ...(match?.[1] ? { protocol: match[1] } : {}),
    host: host ? host.split('.') : [],
    path,
    ...(params.length > 0 ? { query: params.map(exportKeyValue) } : {}),
  };
}

function exportKeyValue(kv: KeyValue): Json {
  return {
    key: kv.key,
    value: kv.value,
    ...(kv.enabled ? {} : { disabled: true }),
    ...(kv.description ? { description: kv.description } : {}),
  };
}

// ── Helpers ─────────────────────────────────────────────────────────────

function asRecord(value: unknown): Json | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';
}

/** Postman descriptions are a string or `{ content, type }`. */
function describe(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : str(asRecord(value)?.content);
  return text || undefined;
}

/** Keeps a source id when it is a safe file name, otherwise assigns a new one. */
function idOr(value: unknown): string {
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : randomUUID();
}
