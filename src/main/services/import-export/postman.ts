/**
 * Postman Collection v2.0/v2.1 and Postman environment converters (data-model.md §5).
 * Pure functions: input is parsed JSON, output is Hubble models plus warnings.
 */
import { randomUUID } from 'node:crypto';
import { ID_PATTERN } from '../../../shared/constants';
import {
  DEFAULT_REDIRECT_URI,
  type Auth,
  type Body,
  type Environment,
  type KeyValue,
  type MultipartField,
  type Project,
  type RawLanguage,
  type RequestDefinition,
  type TreeItem,
  type Variable,
} from '../../../shared/models';
import { mapRequestText, mapTags, postmanName, tagLabel } from '../../../shared/inline';
import { buildQuery, isLoopbackHttpUrl, splitUrl } from '../../../shared/url';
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

const RAW_LANGUAGES: readonly string[] = ['text', 'xml', 'html', 'javascript'];

/**
 * Converts again a body an older version kept as unsupported (phase 1 had no formdata, file or
 * graphql bodies), clearing file paths as an import does. Other bodies are returned as they are.
 */
export function upgradeBody(request: RequestDefinition): Body {
  if (request.body.type !== 'unsupported') return request.body;
  const body = convertBody(request.body.original, request.headers, request.name, {});
  if (body.type === 'binary') return { type: 'binary', filePath: '' };
  if (body.type === 'multipart') {
    return {
      type: 'multipart',
      fields: body.fields.map((f) => (f.kind === 'file' ? { ...f, value: '' } : f)),
    };
  }
  return body;
}

/** File paths are kept here; the import service clears them all (with a warning) afterwards. */
export function convertBody(
  raw: unknown,
  headers: KeyValue[],
  name: string,
  warnings: Warnings,
): Body {
  const body = asRecord(raw);
  if (!body || body.disabled === true || body.mode === undefined) return { type: 'none' };
  switch (body.mode) {
    case 'raw': {
      const language = str(asRecord(asRecord(body.options)?.raw)?.language);
      const jsonHeader = headers.some(
        (h) => h.enabled && h.key.toLowerCase() === 'content-type' && h.value.includes('json'),
      );
      if (language === 'json' || (language === '' && jsonHeader)) {
        return { type: 'json', text: str(body.raw) };
      }
      return {
        type: 'raw',
        language: RAW_LANGUAGES.includes(language) ? (language as RawLanguage) : 'text',
        text: str(body.raw),
      };
    }
    case 'urlencoded':
      return { type: 'form-urlencoded', fields: asArray(body.urlencoded).flatMap(convertKeyValue) };
    case 'graphql': {
      const graphql = asRecord(body.graphql);
      return { type: 'graphql', query: str(graphql?.query), variables: str(graphql?.variables) };
    }
    case 'formdata':
      return { type: 'multipart', fields: asArray(body.formdata).flatMap(convertFormField) };
    case 'file':
      return { type: 'binary', filePath: fileSrc(asRecord(body.file)?.src) };
  }
  addWarning(warnings, `Unsupported body type (${str(body.mode) || 'unknown'})`, name);
  return { type: 'unsupported', original: raw };
}

function convertFormField(raw: unknown): MultipartField[] {
  const kv = asRecord(raw);
  if (!kv) return [];
  const description = describe(kv.description);
  const file = kv.type === 'file';
  return [
    {
      key: str(kv.key),
      enabled: kv.disabled !== true,
      kind: file ? 'file' : 'text',
      value: file ? fileSrc(kv.src) : str(kv.value),
      ...(description ? { description } : {}),
    },
  ];
}

/** Postman `src` is a path or a list of paths; Hubble keeps one. */
function fileSrc(src: unknown): string {
  return str(Array.isArray(src) ? src[0] : src);
}

/** Postman auth parameters: v2.1 `[{ key, value }]` or v2.0 `{ key: value }`. */
function authParams(auth: Json, type: string): Record<string, string> {
  const raw = auth[type];
  const entries = Array.isArray(raw)
    ? raw.flatMap((e: unknown) => {
        const kv = asRecord(e);
        return kv ? [[str(kv.key), str(kv.value)]] : [];
      })
    : Object.entries(asRecord(raw) ?? {}).map(([k, v]) => [k, str(v)]);
  return Object.fromEntries(entries) as Record<string, string>;
}

/**
 * `undefined` inherits from the parent; `noauth` clears; bearer, basic, apikey and the
 * client-credentials / authorization-code OAuth 2.0 grants are mapped (tokens are not
 * imported); the rest warn.
 */
function convertAuth(raw: unknown, inherited: Auth, name: string, warnings: Warnings): Auth {
  const auth = asRecord(raw);
  if (!auth) return inherited;
  const type = str(auth.type);
  if (type === 'inherit') return inherited;
  if (type === 'noauth' || type === '') return { type: 'none' };
  const p = authParams(auth, type);
  const get = (key: string): string => p[key] ?? '';
  if (type === 'bearer') return { type: 'bearer', token: get('token') };
  if (type === 'basic')
    return { type: 'basic', username: get('username'), password: get('password') };
  if (type === 'apikey') {
    return {
      type: 'apikey',
      key: get('key'),
      value: get('value'),
      addTo: get('in') === 'query' ? 'query' : 'header',
    };
  }
  const grant = get('grant_type') || 'authorization_code';
  if (
    type === 'oauth2' &&
    ['client_credentials', 'authorization_code', 'authorization_code_with_pkce'].includes(grant)
  ) {
    // Hubble listens for the login redirect on this machine; any other URI could never work.
    let redirectUri = get('redirect_uri') || DEFAULT_REDIRECT_URI;
    if (!isLoopbackHttpUrl(redirectUri)) {
      addWarning(warnings, `OAuth 2.0 redirect URI replaced with ${DEFAULT_REDIRECT_URI}`, name);
      redirectUri = DEFAULT_REDIRECT_URI;
    }
    if ((get('addTokenTo') || 'header') !== 'header') {
      addWarning(warnings, 'OAuth 2.0 token is sent in the Authorization header', name);
    }
    return {
      type: 'oauth2',
      grantType: grant === 'client_credentials' ? 'client_credentials' : 'authorization_code',
      accessTokenUrl: get('accessTokenUrl'),
      authUrl: get('authUrl'),
      clientId: get('clientId'),
      clientSecret: get('clientSecret'),
      scope: get('scope'),
      redirectUri,
      clientAuth: get('client_authentication') === 'body' ? 'body' : 'header',
      accessToken: '',
      refreshToken: '',
      expiresAt: null,
      headerPrefix: get('headerPrefix') || 'Bearer',
    };
  }
  addWarning(warnings, `Unsupported auth (${type === 'oauth2' ? `oauth2 ${grant}` : type})`, name);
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

export function exportCollection(project: Project, warnings: Warnings = {}): Json {
  // A variable with exactly a tag's name wins over the tag, so it is exported as a variable.
  const defined = new Set(project.variables.filter((v) => v.enabled).map((v) => v.key));
  const exportItems = (items: TreeItem[]): Json[] =>
    items.map((item) =>
      item.kind === 'folder'
        ? { id: item.id, name: item.name, item: exportItems(item.items) }
        : {
            id: item.id,
            name: item.name,
            request: exportRequest(
              mapRequestText(
                item,
                (text) => exportTags(text, `${project.name}: ${item.name}`, warnings, defined),
                true,
              ),
            ),
          },
    );
  return {
    info: { _postman_id: project.id, name: project.name, schema: POSTMAN_SCHEMA_V21 },
    item: exportItems(project.items),
    variable: project.variables.map((v) => ({
      key: v.key,
      value: exportVariableValue(v, project.name, warnings),
      type: v.secret ? 'secret' : 'default',
      ...(v.enabled ? {} : { disabled: true }),
    })),
  };
}

export function exportEnvironment(env: Environment, warnings: Warnings = {}): Json {
  return {
    id: env.id,
    name: env.name,
    values: env.variables.map((v) => ({
      key: v.key,
      value: exportVariableValue(v, env.name, warnings),
      type: v.secret ? 'secret' : 'default',
      enabled: v.enabled,
    })),
    _postman_variable_scope: 'environment',
  };
}

export const DYNAMIC_EXPORTED_EMPTY = 'Dynamic variables exported empty (no Postman equivalent)';

/** Inline tags become Postman dynamic variables, or empty with a warning naming `owner`. */
function exportTags(
  text: string,
  owner: string,
  warnings: Warnings,
  defined: ReadonlySet<string> = new Set(),
): string {
  return mapTags(text, (source, tag) => {
    if (defined.has(tag)) return undefined;
    const name = postmanName(source);
    if (name) return `{{${name}}}`;
    const what = source.kind === 'generated' ? tagLabel(source, () => undefined) : 'From response';
    const subject = `${owner} (${what})`;
    if (!warnings[DYNAMIC_EXPORTED_EMPTY]?.includes(subject)) {
      addWarning(warnings, DYNAMIC_EXPORTED_EMPTY, subject);
    }
    return '';
  });
}

/** A dynamic variable becomes its Postman dynamic variable, or empty with a warning. */
function exportVariableValue(v: Variable, owner: string, warnings: Warnings): string {
  const { source } = v;
  if (!source) return exportTags(v.value, `${owner}: ${v.key}`, warnings);
  const name = postmanName(source);
  if (name) return `{{${name}}}`;
  addWarning(warnings, DYNAMIC_EXPORTED_EMPTY, `${owner}: ${v.key}`);
  return '';
}

function exportRequest(req: RequestDefinition): Json {
  return {
    method: req.method,
    header: req.headers.map(exportKeyValue),
    url: exportUrl(req.url, req.params),
    auth: exportAuth(req.auth),
    ...exportBody(req.body),
    ...(req.docs ? { description: req.docs } : {}),
  };
}

function exportAuth(auth: Auth): Json {
  const params = (values: Record<string, string>): Json[] =>
    Object.entries(values).map(([key, value]) => ({ key, value, type: 'string' }));
  switch (auth.type) {
    case 'none':
      return { type: 'noauth' };
    case 'bearer':
      return { type: 'bearer', bearer: params({ token: auth.token }) };
    case 'basic':
      return { type: 'basic', basic: params({ username: auth.username, password: auth.password }) };
    case 'apikey':
      return {
        type: 'apikey',
        apikey: params({ key: auth.key, value: auth.value, in: auth.addTo }),
      };
    case 'oauth2':
      // Tokens are not exported. Hubble always uses PKCE for the authorization code grant.
      return {
        type: 'oauth2',
        oauth2: params({
          grant_type:
            auth.grantType === 'client_credentials'
              ? 'client_credentials'
              : 'authorization_code_with_pkce',
          ...(auth.grantType === 'authorization_code' ? { challengeAlgorithm: 'S256' } : {}),
          accessTokenUrl: auth.accessTokenUrl,
          authUrl: auth.authUrl,
          clientId: auth.clientId,
          clientSecret: auth.clientSecret,
          scope: auth.scope,
          redirect_uri: auth.redirectUri,
          client_authentication: auth.clientAuth,
          headerPrefix: auth.headerPrefix,
          addTokenTo: 'header',
        }),
      };
  }
}

function exportBody(body: Body): Json {
  switch (body.type) {
    case 'none':
      return {};
    case 'json':
      return { body: { mode: 'raw', raw: body.text, options: { raw: { language: 'json' } } } };
    case 'raw':
      return {
        body: { mode: 'raw', raw: body.text, options: { raw: { language: body.language } } },
      };
    case 'form-urlencoded':
      return { body: { mode: 'urlencoded', urlencoded: body.fields.map(exportKeyValue) } };
    case 'graphql':
      return {
        body: { mode: 'graphql', graphql: { query: body.query, variables: body.variables } },
      };
    case 'multipart':
      return {
        body: {
          mode: 'formdata',
          formdata: body.fields.map((f) => ({
            key: f.key,
            ...(f.kind === 'file'
              ? { type: 'file', src: f.value }
              : { type: 'text', value: f.value }),
            ...(f.enabled ? {} : { disabled: true }),
            ...(f.description ? { description: f.description } : {}),
          })),
        },
      };
    case 'binary':
      return { body: { mode: 'file', file: { src: body.filePath } } };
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
