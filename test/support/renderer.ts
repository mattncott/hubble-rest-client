/** Renderer test helpers: a stubbed `window.hubble` and store resets. */
import { vi } from 'vitest';
import type { HubbleApi } from '../../src/shared/ipc-contract';
import {
  DEFAULT_SETTINGS,
  type Environment,
  type Project,
  type ResponseResult,
  type Settings,
} from '../../src/shared/models';
import { useTabs } from '../../src/renderer/stores/tabs-store';
import { useUi } from '../../src/renderer/stores/ui-store';
import { useWorkspace } from '../../src/renderer/stores/workspace-store';

export function okResponse(overrides: Partial<ResponseResult> = {}): ResponseResult {
  return {
    status: 200,
    statusText: 'OK',
    headers: [['content-type', 'application/json']],
    bodyText: '{"ok":true}',
    contentType: 'application/json',
    sizeBytes: 11,
    timeMs: 42,
    truncated: false,
    unresolved: [],
    ...overrides,
  };
}

/** Every bridge method as a `vi.fn` with a harmless default. Override per test with `mock*`. */
export function installFakeApi() {
  const api = {
    app: {
      info: vi
        .fn<HubbleApi['app']['info']>()
        .mockResolvedValue({ version: '1.0.0', platform: 'test' }),
    },
    workspace: {
      list: vi.fn<HubbleApi['workspace']['list']>().mockResolvedValue([]),
      save: vi.fn<HubbleApi['workspace']['save']>().mockResolvedValue(undefined),
      delete: vi.fn<HubbleApi['workspace']['delete']>().mockResolvedValue(undefined),
    },
    env: {
      list: vi.fn<HubbleApi['env']['list']>().mockResolvedValue([]),
      save: vi.fn<HubbleApi['env']['save']>().mockResolvedValue(undefined),
      delete: vi.fn<HubbleApi['env']['delete']>().mockResolvedValue(undefined),
    },
    settings: {
      get: vi.fn<HubbleApi['settings']['get']>().mockResolvedValue(DEFAULT_SETTINGS),
      update: vi.fn<HubbleApi['settings']['update']>().mockResolvedValue(DEFAULT_SETTINGS),
    },
    http: {
      send: vi.fn<HubbleApi['http']['send']>().mockResolvedValue(okResponse()),
      cancel: vi.fn<HubbleApi['http']['cancel']>().mockResolvedValue(undefined),
      saveBody: vi.fn<HubbleApi['http']['saveBody']>().mockResolvedValue(null),
      curl: vi.fn<HubbleApi['http']['curl']>().mockResolvedValue("curl 'http://x'"),
    },
    files: {
      pick: vi.fn<HubbleApi['files']['pick']>().mockResolvedValue(null),
    },
    vars: {
      test: vi
        .fn<HubbleApi['vars']['test']>()
        .mockResolvedValue({ value: 'tested', sourceTokens: [] }),
    },
    oauth: {
      getToken: vi
        .fn<HubbleApi['oauth']['getToken']>()
        .mockResolvedValue({ accessToken: 'at', refreshToken: '', expiresAt: null }),
      cancel: vi.fn<HubbleApi['oauth']['cancel']>().mockResolvedValue(undefined),
    },
    history: {
      list: vi.fn<HubbleApi['history']['list']>().mockResolvedValue([]),
      get: vi.fn<HubbleApi['history']['get']>().mockResolvedValue(null),
      delete: vi.fn<HubbleApi['history']['delete']>().mockResolvedValue(undefined),
    },
    cookies: {
      list: vi.fn<HubbleApi['cookies']['list']>().mockResolvedValue([]),
      delete: vi.fn<HubbleApi['cookies']['delete']>().mockResolvedValue(undefined),
      clear: vi.fn<HubbleApi['cookies']['clear']>().mockResolvedValue(undefined),
    },
    io: {
      inspect: vi
        .fn<HubbleApi['io']['inspect']>()
        .mockResolvedValue({ kind: 'hubble', conflicts: [] }),
      import: vi.fn<HubbleApi['io']['import']>().mockResolvedValue({
        kind: 'hubble',
        projects: 1,
        environments: 0,
        requests: 2,
        warnings: {},
      }),
      exportHubble: vi.fn<HubbleApi['io']['exportHubble']>().mockResolvedValue(null),
      exportPostman: vi.fn<HubbleApi['io']['exportPostman']>().mockResolvedValue(null),
    },
    updates: {
      getState: vi.fn<HubbleApi['updates']['getState']>().mockResolvedValue({ state: 'idle' }),
      check: vi.fn<HubbleApi['updates']['check']>().mockResolvedValue(undefined),
      install: vi.fn<HubbleApi['updates']['install']>().mockResolvedValue(undefined),
    },
    events: {
      onUpdateState: vi.fn<HubbleApi['events']['onUpdateState']>().mockReturnValue(() => undefined),
    },
  } satisfies HubbleApi;
  vi.stubGlobal('hubble', api);
  return api;
}

export type FakeApi = ReturnType<typeof installFakeApi>;

/** Puts all three stores back to their initial state, then applies the given workspace data. */
export function resetStores(
  data: { projects?: Project[]; environments?: Environment[]; settings?: Partial<Settings> } = {},
): void {
  useUi.setState(useUi.getInitialState(), true);
  useTabs.setState(useTabs.getInitialState(), true);
  useWorkspace.setState(useWorkspace.getInitialState(), true);
  useWorkspace.setState({
    loaded: true,
    projects: data.projects ?? [],
    environments: data.environments ?? [],
    settings: { ...DEFAULT_SETTINGS, ...data.settings },
  });
}
