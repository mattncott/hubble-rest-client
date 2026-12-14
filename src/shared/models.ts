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
  value: string;
  secret: boolean;
  enabled: boolean;
}

export type Auth = { type: 'none' } | { type: 'bearer'; token: string; prefix?: string };

export type Body =
  | { type: 'none' }
  | { type: 'json'; text: string }
  | { type: 'form-urlencoded'; fields: KeyValue[] }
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
