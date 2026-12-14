/**
 * The single typed map of IPC channels (renderer → main via `invoke`).
 * Channel names are `<namespace>:<method>`; the preload bridge exposes each one
 * as `window.hubble.<namespace>.<method>(...args)`.
 * Every channel's arguments are validated in main by the zod schema in `schemas.ts`.
 */
import type {
  Environment,
  Id,
  ImportKind,
  ImportSummary,
  Project,
  RequestDefinition,
  ResponseResult,
  Settings,
  UpdateState,
} from './models';

export interface SendRequestArgs {
  /** Caller-chosen id used to cancel this send. */
  sendId: string;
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
  /** Writes Postman collections + environments into a chosen folder. Returns the folder. */
  'io:exportPostman': { args: [args: { includeSecrets: boolean }]; result: string | null };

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
