/**
 * The single typed map of IPC channels (renderer → main via `invoke`).
 * Channel names are `<namespace>:<method>`; the preload bridge exposes each one
 * as `window.hubble.<namespace>.<method>(...args)`.
 * Every channel's arguments are validated in main by the zod schema in `schemas.ts`.
 */
import type {
  CookieInfo,
  Environment,
  HistoryEntry,
  HistorySummary,
  OAuthTokens,
  Id,
  ImportKind,
  ImportSummary,
  Project,
  RequestDefinition,
  ResponseResult,
  Settings,
  SourceTokens,
  UpdateState,
  Variable,
} from './models';

export interface SendRequestArgs {
  /** Caller-chosen id used to cancel this send. */
  sendId: string;
  projectId: Id;
  request: RequestDefinition;
  /** Also return the request exactly as sent, as a curl command (Send and copy as cURL). */
  withCurl?: boolean;
}

export interface RequestArgs {
  projectId: Id;
  request: RequestDefinition;
}

export type ImportConflictMode = 'replace' | 'copy';

export interface ImportInspection {
  kind: ImportKind;
  /** Names of existing projects/environments whose ids collide with the file. */
  conflicts: string[];
}

export interface AppInfo {
  version: string;
  platform: string;
}

export interface IpcContract {
  'app:info': { args: []; result: AppInfo };

  'workspace:list': { args: []; result: Project[] };
  'workspace:save': { args: [project: Project]; result: undefined };
  'workspace:delete': { args: [id: Id]; result: undefined };

  'env:list': { args: []; result: Environment[] };
  'env:save': { args: [environment: Environment]; result: undefined };
  'env:delete': { args: [id: Id]; result: undefined };

  'settings:get': { args: []; result: Settings };
  'settings:update': { args: [patch: Partial<Settings>]; result: Settings };

  'http:send': { args: [args: SendRequestArgs]; result: ResponseResult };
  'http:cancel': { args: [sendId: string]; result: undefined };
  /** Shows a save dialog and writes the bytes. Returns the path, or null if cancelled. */
  'http:saveBody': { args: [args: { base64: string; fileName: string }]; result: string | null };
  /** The resolved request (variables, auth) as a bash curl command. */
  'http:curl': { args: [args: RequestArgs]; result: string };

  /** Native open dialog; returns the chosen path (now allowed for bodies) or null. */
  'files:pick': { args: []; result: string | null };

  /**
   * Resolves one variable as a send would (sending a source request if its policy says so) and
   * returns the value. `projectId` limits the source request to that project (project variables).
   */
  'vars:test': {
    args: [args: { projectId: Id | null; variable: Variable }];
    result: { value: string; sourceTokens: SourceTokens[] };
  };

  /** Runs the request's OAuth 2.0 flow. Starting a new one cancels the previous. */
  'oauth:getToken': { args: [args: RequestArgs]; result: OAuthTokens };
  /** Cancels the token flow of this request only. */
  'oauth:cancel': { args: [requestId: Id]; result: undefined };

  /** Newest first, without headers and bodies (fetch one with `history:get`). */
  'history:list': { args: [requestId: Id]; result: HistorySummary[] };
  /** One full entry, or null when it is gone. */
  'history:get': { args: [requestId: Id, entryId: Id]; result: HistoryEntry | null };
  /** Deletes the history of these requests, or all history when null. */
  'history:delete': { args: [requestIds: Id[] | null]; result: undefined };

  'cookies:list': { args: []; result: CookieInfo[] };
  'cookies:delete': {
    args: [cookie: { domain: string; path: string; name: string }];
    result: undefined;
  };
  'cookies:clear': { args: []; result: undefined };

  'io:inspect': { args: [text: string]; result: ImportInspection };
  'io:import': {
    args: [args: { text: string; onConflict: ImportConflictMode }];
    result: ImportSummary;
  };
  /** Exports one project (or everything when `projectId` is null). Returns the saved path. */
  'io:exportHubble': {
    args: [args: { projectId: Id | null; includeSecrets: boolean }];
    result: string | null;
  };
  /**
   * Writes Postman collections + environments into a chosen folder. Returns the folder and what
   * could not be converted, or null if cancelled.
   */
  'io:exportPostman': {
    args: [args: { includeSecrets: boolean }];
    result: { folder: string; warnings: Record<string, string[]> } | null;
  };

  'updates:getState': { args: []; result: UpdateState };
  'updates:check': { args: []; result: undefined };
  'updates:install': { args: []; result: undefined };
}

export type Channel = keyof IpcContract;
export type IpcArgs<C extends Channel> = IpcContract[C]['args'];
export type IpcResult<C extends Channel> = IpcContract[C]['result'];

/** Runtime list of channels; `satisfies` makes the compiler reject a missing or extra entry. */
const channelRecord = {
  'app:info': true,
  'workspace:list': true,
  'workspace:save': true,
  'workspace:delete': true,
  'env:list': true,
  'env:save': true,
  'env:delete': true,
  'settings:get': true,
  'settings:update': true,
  'http:send': true,
  'http:cancel': true,
  'http:saveBody': true,
  'http:curl': true,
  'files:pick': true,
  'vars:test': true,
  'oauth:getToken': true,
  'oauth:cancel': true,
  'history:list': true,
  'history:get': true,
  'history:delete': true,
  'cookies:list': true,
  'cookies:delete': true,
  'cookies:clear': true,
  'io:inspect': true,
  'io:import': true,
  'io:exportHubble': true,
  'io:exportPostman': true,
  'updates:getState': true,
  'updates:check': true,
  'updates:install': true,
} as const satisfies Record<Channel, true>;

export const CHANNELS = Object.keys(channelRecord) as Channel[];

/** Main → renderer push events. */
export interface IpcEvents {
  'updates:state': UpdateState;
}
export const UPDATE_STATE_EVENT = 'updates:state' satisfies keyof IpcEvents;

type Namespace<C extends string> = C extends `${infer NS}:${string}` ? NS : never;
type MethodsOf<NS extends string> = {
  [C in Channel as C extends `${NS}:${infer M}` ? M : never]: (
    ...args: IpcArgs<C>
  ) => Promise<IpcResult<C>>;
};

/** Shape of `window.hubble`, derived from the contract. */
export type HubbleApi = { [NS in Namespace<Channel>]: MethodsOf<NS> } & {
  events: {
    onUpdateState(listener: (state: UpdateState) => void): () => void;
  };
};
