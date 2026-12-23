/** zod schemas for entities and for every renderer → main IPC payload. */
import { z } from 'zod';
import type { Channel, IpcArgs } from './ipc-contract';
import {
  GENERATOR_TYPES,
  type Environment,
  type HistoryEntry,
  type HistorySummary,
  type KeyValue,
  type MultipartField,
  type Project,
  type Settings,
  type TreeItem,
  type Variable,
  type VariableSource,
} from './models';
import {
  ID_PATTERN,
  MAX_EXPANDED_IDS,
  MAX_IMPORT_BYTES,
  MAX_PICKED_FILES,
  MAX_SAVE_BODY_BYTES,
  METHOD_PATTERN,
} from './constants';

// The renderer uses these schemas too and its CSP forbids eval: never compile parsers.
z.config({ jitless: true });

/** Ids become file names, so they are restricted to a safe alphabet. */
const id = z.string().regex(ID_PATTERN, 'Invalid id');
const name = z.string().max(500);
const text = z.string().max(10_000_000);

export const keyValueSchema: z.ZodType<KeyValue> = z.object({
  key: text,
  value: text,
  enabled: z.boolean(),
  description: text.exactOptional(),
});

/** Bounds keep `max - min` within what crypto.randomInt accepts (2^48). */
const INT_BOUND = 1e12;

export const variableSourceSchema: z.ZodType<VariableSource> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('generated'),
    generator: z.enum(GENERATOR_TYPES),
    format: z.string().max(200).exactOptional(),
    utc: z.boolean().exactOptional(),
    offset: z.number().int().min(-INT_BOUND).max(INT_BOUND).exactOptional(),
    offsetUnit: z.enum(['seconds', 'minutes', 'hours', 'days']).exactOptional(),
    min: z.number().int().min(-INT_BOUND).max(INT_BOUND).exactOptional(),
    max: z.number().int().min(-INT_BOUND).max(INT_BOUND).exactOptional(),
  }),
  z.object({
    kind: z.literal('response'),
    requestId: z.union([id, z.literal('')]),
    from: z.enum(['body', 'header']),
    path: z.string().max(1000),
    policy: z.enum(['always', 'expired', 'never']),
    maxAge: z.number().int().min(0).max(1_000_000),
    maxAgeUnit: z.enum(['seconds', 'minutes', 'hours']),
  }),
]);

export const variableSchema: z.ZodType<Variable> = z.object({
  key: text,
  value: text,
  secret: z.boolean(),
  enabled: z.boolean(),
  source: variableSourceSchema.exactOptional(),
});

const filePath = z.string().max(4096);

export const multipartFieldSchema: z.ZodType<MultipartField> = z.object({
  key: text,
  enabled: z.boolean(),
  description: text.exactOptional(),
  kind: z.enum(['text', 'file']),
  value: text,
});

const authSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('bearer'), token: text, prefix: text.exactOptional() }),
  z.object({ type: z.literal('basic'), username: text, password: text }),
  z.object({
    type: z.literal('apikey'),
    key: text,
    value: text,
    addTo: z.enum(['header', 'query']),
  }),
  z.object({
    type: z.literal('oauth2'),
    grantType: z.enum(['client_credentials', 'authorization_code']),
    accessTokenUrl: text,
    authUrl: text,
    clientId: text,
    clientSecret: text,
    scope: text,
    redirectUri: text,
    clientAuth: z.enum(['header', 'body']),
    accessToken: text,
    refreshToken: text,
    expiresAt: z.number().nullable(),
    headerPrefix: text,
  }),
]);

const bodySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('json'), text }),
  z.object({ type: z.literal('form-urlencoded'), fields: z.array(keyValueSchema) }),
  z.object({
    type: z.literal('raw'),
    language: z.enum(['text', 'xml', 'html', 'javascript']),
    text,
  }),
  z.object({ type: z.literal('graphql'), query: text, variables: text }),
  z.object({
    type: z.literal('multipart'),
    fields: z.array(multipartFieldSchema),
  }),
  z.object({ type: z.literal('binary'), filePath }),
  z.object({ type: z.literal('unsupported'), original: z.unknown() }),
]);

export const requestSchema = z.object({
  kind: z.literal('request'),
  id,
  name,
  method: z.string().min(1).max(100).regex(METHOD_PATTERN, 'Invalid HTTP method token'),
  url: text,
  params: z.array(keyValueSchema),
  headers: z.array(keyValueSchema),
  auth: authSchema,
  body: bodySchema,
  docs: text.exactOptional(),
});

export const treeItemSchema: z.ZodType<TreeItem> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('folder'), id, name, items: z.array(treeItemSchema) }),
    requestSchema,
  ]),
);

export const projectSchema: z.ZodType<Project> = z.object({
  id,
  name,
  variables: z.array(variableSchema),
  items: z.array(treeItemSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const environmentSchema: z.ZodType<Environment> = z.object({
  id,
  name,
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .exactOptional(),
  variables: z.array(variableSchema),
});

/** The object schema behind `settingsSchema`: storage checks each field on its own. */
export const settingsShape = z.object({
  activeEnvironmentId: id.nullable(),
  themeId: z.string().min(1).max(100),
  requestTimeoutMs: z.number().int().min(0).max(3_600_000),
  autoUpdate: z.boolean(),
  openTabs: z.array(z.object({ requestId: id, projectId: id })).max(200),
  activeTabRequestId: id.nullable(),
  sidebarWidth: z.number().min(0).max(10_000),
  requestPaneRatio: z.number().min(0).max(1),
  secretsEncrypted: z.boolean(),
  saveHistory: z.boolean(),
  cookiesEnabled: z.boolean(),
  pickedFiles: z.array(filePath).max(MAX_PICKED_FILES),
  windowBounds: z
    .object({
      x: z.number().int(),
      y: z.number().int(),
      width: z.number().int().min(0).max(100_000),
      height: z.number().int().min(0).max(100_000),
      maximized: z.boolean(),
    })
    .nullable(),
  expandedIds: z.array(id).max(MAX_EXPANDED_IDS).nullable(),
});

export const settingsSchema: z.ZodType<Settings> = settingsShape;

/** Settings the renderer may change. `secretsEncrypted`, `pickedFiles`, `windowBounds`: main's. */
const patchShape = settingsShape.omit({
  secretsEncrypted: true,
  pickedFiles: true,
  windowBounds: true,
}).shape;
type PatchShape = typeof patchShape;
// `.partial()` would allow explicit `undefined` values; exactOptional matches `Partial<Settings>`.
export const settingsPatchSchema: z.ZodType<Partial<Settings>> = z.object(
  Object.fromEntries(Object.entries(patchShape).map(([k, s]) => [k, s.exactOptional()])) as {
    [K in keyof PatchShape]: z.ZodExactOptional<PatchShape[K]>;
  },
);

const historyEntryShape = z.object({
  id,
  timestamp: z.string(),
  method: z.string(),
  url: text,
  status: z.number(),
  statusText: z.string(),
  headers: z.array(z.tuple([z.string(), z.string()])),
  contentType: z.string(),
  bodyText: text,
  bodyBase64: text.exactOptional(),
  sizeBytes: z.number(),
  timeMs: z.number(),
  truncated: z.boolean(),
  error: z.string().exactOptional(),
  environmentId: id.exactOptional(),
});

export const historyEntrySchema: z.ZodType<HistoryEntry> = historyEntryShape;

/** Parsing a stored entry with it drops the headers and (sealed) body without reading them. */
export const historySummarySchema: z.ZodType<HistorySummary> = historyEntryShape.pick({
  id: true,
  timestamp: true,
  method: true,
  url: true,
  status: true,
  statusText: true,
  sizeBytes: true,
  timeMs: true,
  error: true,
});

const none = z.tuple([]);
const requestArgs = z.tuple([z.object({ projectId: id, request: requestSchema })]);

export const ipcArgSchemas: { [C in Channel]: z.ZodType<IpcArgs<C>> } = {
  'app:info': none,
  'workspace:list': none,
  'workspace:save': z.tuple([projectSchema]),
  'workspace:delete': z.tuple([id]),
  'env:list': none,
  'env:save': z.tuple([environmentSchema]),
  'env:delete': z.tuple([id]),
  'settings:get': none,
  'settings:update': z.tuple([settingsPatchSchema]),
  'http:send': z.tuple([
    z.object({
      sendId: id,
      projectId: id,
      request: requestSchema,
      withCurl: z.boolean().exactOptional(),
    }),
  ]),
  'http:cancel': z.tuple([id]),
  'http:saveBody': z.tuple([
    z.object({
      base64: z.base64().max(Math.ceil(MAX_SAVE_BODY_BYTES / 3) * 4),
      fileName: z.string().min(1).max(255),
    }),
  ]),
  'http:curl': requestArgs,
  'files:pick': none,
  'vars:test': z.tuple([z.object({ projectId: id.nullable(), variable: variableSchema })]),
  'oauth:getToken': requestArgs,
  'oauth:cancel': z.tuple([id]),
  'history:list': z.tuple([id]),
  'history:get': z.tuple([id, id]),
  'history:delete': z.tuple([z.array(id).max(100_000).nullable()]),
  'cookies:list': none,
  'cookies:delete': z.tuple([
    z.object({ domain: z.string().max(500), path: z.string().max(4096), name: text }),
  ]),
  'cookies:clear': none,
  'io:inspect': z.tuple([z.string().max(MAX_IMPORT_BYTES)]),
  'io:import': z.tuple([
    z.object({
      text: z.string().max(MAX_IMPORT_BYTES),
      onConflict: z.enum(['replace', 'copy']),
    }),
  ]),
  'io:exportHubble': z.tuple([z.object({ projectId: id.nullable(), includeSecrets: z.boolean() })]),
  'io:exportPostman': z.tuple([z.object({ includeSecrets: z.boolean() })]),
  'updates:getState': none,
  'updates:check': none,
  'updates:install': none,
};
