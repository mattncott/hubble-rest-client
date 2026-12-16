/** Entity types shared by main and renderer (data-model.md §1). */

export type Id = string;

export const STANDARD_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
] as const;
export type HttpMethod = (typeof STANDARD_METHODS)[number];

export interface KeyValue {
  key: string;
  value: string;
  enabled: boolean;
  description?: string;
}

export interface Variable {
  key: string;
  /** The value of a static variable (kept, but unused, while `source` is set). */
  value: string;
  secret: boolean;
  enabled: boolean;
  /** How a dynamic variable gets its value on each send. Absent: a static variable. */
  source?: VariableSource;
}

export const GENERATOR_TYPES = [
  'uuid',
  'datetime',
  'timestamp',
  'timestampMs',
  'firstName',
  'lastName',
  'fullName',
  'email',
  'phone',
  'street',
  'city',
  'postcode',
  'country',
  'address',
  'company',
  'integer',
  'boolean',
  'word',
  'sentence',
] as const;
export type GeneratorType = (typeof GENERATOR_TYPES)[number];

export type OffsetUnit = 'seconds' | 'minutes' | 'hours' | 'days';

/** Random data, generated afresh for every send. */
export interface GeneratedSource {
  kind: 'generated';
  generator: GeneratorType;
  /** `datetime`: token format (empty: ISO 8601), UTC or local time, and an offset from now. */
  format?: string;
  utc?: boolean;
  offset?: number;
  offsetUnit?: OffsetUnit;
  /** `integer`: inclusive bounds. */
  min?: number;
  max?: number;
}

export type SendPolicy = 'always' | 'expired' | 'never';
export type MaxAgeUnit = 'seconds' | 'minutes' | 'hours';

/** A value taken from the (last) response of another request. */
export interface ResponseSource {
  kind: 'response';
  /** The source request; empty until one is picked. */
  requestId: Id;
  from: 'body' | 'header';
  /** A JSONPath for `body`, a header name for `header`. */
  path: string;
  policy: SendPolicy;
  /** `expired`: the last response is reused while younger than this. */
  maxAge: number;
  maxAgeUnit: MaxAgeUnit;
}

export type VariableSource = GeneratedSource | ResponseSource;

export type OAuth2GrantType = 'client_credentials' | 'authorization_code';

export interface OAuth2Auth {
  type: 'oauth2';
  grantType: OAuth2GrantType;
  accessTokenUrl: string;
  /** Authorization endpoint (authorization code only). */
  authUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  redirectUri: string;
  /** Send client credentials as HTTP Basic (`header`) or in the form body. */
  clientAuth: 'header' | 'body';
  accessToken: string;
  refreshToken: string;
  /** Epoch ms; null when unknown. */
  expiresAt: number | null;
  headerPrefix: string;
}

export type Auth =
  | { type: 'none' }
  | { type: 'bearer'; token: string; prefix?: string }
  | { type: 'basic'; username: string; password: string }
  | { type: 'apikey'; key: string; value: string; addTo: 'header' | 'query' }
  | OAuth2Auth;

/** Auth fields that hold credentials: sealed at rest and redacted on export. */
export const SECRET_AUTH_FIELDS: Record<Auth['type'], readonly string[]> = {
  none: [],
  bearer: ['token'],
  basic: ['password'],
  apikey: ['value'],
  oauth2: ['clientSecret', 'accessToken', 'refreshToken'],
};

export const DEFAULT_REDIRECT_URI = 'http://127.0.0.1:53682/callback';

export type OAuthTokens = Pick<OAuth2Auth, 'accessToken' | 'refreshToken' | 'expiresAt'>;

export type RawLanguage = 'text' | 'xml' | 'html' | 'javascript';

export const RAW_CONTENT_TYPES: Record<RawLanguage, string> = {
  text: 'text/plain',
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
};

export interface MultipartField {
  key: string;
  enabled: boolean;
  description?: string;
  kind: 'text' | 'file';
  /** Text value, or an absolute file path for `file` fields. */
  value: string;
}

export type Body =
  | { type: 'none' }
  | { type: 'json'; text: string }
  | { type: 'form-urlencoded'; fields: KeyValue[] }
  | { type: 'raw'; language: RawLanguage; text: string }
  | { type: 'graphql'; query: string; variables: string }
  | { type: 'multipart'; fields: MultipartField[] }
  | { type: 'binary'; filePath: string }
  | { type: 'unsupported'; original: unknown };

export interface RequestDefinition {
  kind: 'request';
  id: Id;
  name: string;
  /** A standard method or any custom verb. */
  method: string;
  /** May contain `{{vars}}`; the query string lives in `params`. */
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  auth: Auth;
  body: Body;
  docs?: string;
}

export interface Folder {
  kind: 'folder';
  id: Id;
  name: string;
  items: TreeItem[];
}

export type TreeItem = Folder | RequestDefinition;

export interface Project {
  id: Id;
  name: string;
  variables: Variable[];
  items: TreeItem[];
  createdAt: string;
  updatedAt: string;
}

export interface Environment {
  id: Id;
  name: string;
  color?: string;
  variables: Variable[];
}

export interface OpenTab {
  requestId: Id;
  projectId: Id;
}

/** The main window's normal (not maximized) bounds, in screen pixels. */
export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface Settings {
  activeEnvironmentId: Id | null;
  themeId: string;
  requestTimeoutMs: number;
  autoUpdate: boolean;
  openTabs: OpenTab[];
  activeTabRequestId: Id | null;
  sidebarWidth: number;
  requestPaneRatio: number;
  /** False when the OS has no keyring and secrets are stored as plain text. */
  secretsEncrypted: boolean;
  saveHistory: boolean;
  cookiesEnabled: boolean;
  /**
   * Files the user picked in a native dialog. Owned by main: only these may be read for
   * multipart and binary bodies, so the renderer cannot make main read arbitrary files.
   */
  pickedFiles: string[];
  /** Saved by main when the window closes and restored on the next launch (owned by main). */
  windowBounds: WindowBounds | null;
  /** Expanded explorer projects and folders; null until the first change (first project open). */
  expandedIds: Id[] | null;
}

export const DEFAULT_SETTINGS: Settings = {
  activeEnvironmentId: null,
  themeId: 'hubble-dark',
  requestTimeoutMs: 30_000,
  autoUpdate: true,
  openTabs: [],
  activeTabRequestId: null,
  sidebarWidth: 260,
  requestPaneRatio: 0.5,
  secretsEncrypted: true,
  saveHistory: true,
  cookiesEnabled: true,
  pickedFiles: [],
  windowBounds: null,
  expandedIds: null,
};

/** Result of sending a request. Kept in memory only (never persisted). */
export interface ResponseResult {
  status: number;
  statusText: string;
  headers: [string, string][];
  /** Decoded text for textual content types; empty for binary. */
  bodyText: string;
  /** Raw bytes for images and binary content. */
  bodyBase64?: string;
  contentType: string;
  sizeBytes: number;
  timeMs: number;
  truncated: boolean;
  /** Variable names that could not be resolved when the request was built. */
  unresolved: string[];
  /** Network-level failure (DNS, refused, timeout, cancel). `status` is 0 when set. */
  error?: string;
  /** OAuth 2.0 tokens refreshed before sending; the renderer stores them on the request. */
  tokens?: OAuthTokens;
  /** The request exactly as sent, as a curl command (only when the send asked for it). */
  curl?: string;
  /** Why `curl` could not be built (the request was still sent). */
  curlError?: string;
  /** OAuth 2.0 tokens refreshed by source requests sent for from-response variables. */
  sourceTokens?: SourceTokens[];
}

/** Tokens refreshed while sending another request; the renderer stores them on that request. */
export interface SourceTokens {
  projectId: Id;
  requestId: Id;
  tokens: OAuthTokens;
}

/** A stored past response (never the resolved URL, request headers or auth). */
export interface HistoryEntry {
  id: Id;
  timestamp: string;
  method: string;
  /** The URL as typed, with `{{vars}}` unresolved. */
  url: string;
  status: number;
  statusText: string;
  headers: [string, string][];
  contentType: string;
  bodyText: string;
  bodyBase64?: string;
  sizeBytes: number;
  timeMs: number;
  /** The stored body was cut at MAX_HISTORY_BODY_BYTES (or the response was truncated). */
  truncated: boolean;
  error?: string;
  /** The environment active when it was sent (none: no environment). Only reused under it. */
  environmentId?: Id;
}

/** What the history menu lists: an entry without its headers and body (fetched on demand). */
export type HistorySummary = Pick<
  HistoryEntry,
  'id' | 'timestamp' | 'method' | 'url' | 'status' | 'statusText' | 'sizeBytes' | 'timeMs' | 'error'
>;

/** A cookie in the jar as shown in the cookies manager (values never leave main). */
export interface CookieInfo {
  domain: string;
  path: string;
  name: string;
  /** ISO date, or null for a session cookie. */
  expires: string | null;
  secure: boolean;
  httpOnly: boolean;
}

/** `.hubble.json` export file (data-model.md §4). */
export interface HubbleExport {
  format: 'hubble-rest-client';
  formatVersion: 1;
  exportedAt: string;
  appVersion: string;
  projects: Project[];
  environments: Environment[];
}

export type ImportKind = 'hubble' | 'postman-collection' | 'postman-environment';

export interface ImportSummary {
  kind: ImportKind;
  projects: number;
  environments: number;
  requests: number;
  /** Warnings grouped by type, e.g. `{ "Scripts dropped": ["Login", "Logout"] }`. */
  warnings: Record<string, string[]>;
}

export type UpdateState =
  | { state: 'dev' }
  | { state: 'disabled' }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string };
