/**
 * The real `compose()` output called through the registered IPC handlers (testing.md §3),
 * plus the check that every contract channel has a preload wrapper and a main handler (§4).
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compose } from '../../src/main/composition-root';
import { registerIpc } from '../../src/main/ipc';
import { CHANNELS, type Channel, type HubbleApi } from '../../src/shared/ipc-contract';
import {
  environmentSchema,
  ipcArgSchemas,
  projectSchema,
  settingsSchema,
} from '../../src/shared/schemas';
import { makeEnvironment, makeProject, makeRequest } from '../support/builders';
import { FakeCipher, FakeFileDialogs, FakeUpdater } from '../support/fakes';
import { startTestServer, type TestServer } from '../support/test-server';

/** Captures what the preload script registers, and every invoke it forwards. */
const bridge = vi.hoisted(() => {
  const exposed: Record<string, unknown> = {};
  const invoked: unknown[][] = [];
  return { exposed, invoked };
});

vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0-test', isPackaged: false },
  contextBridge: {
    exposeInMainWorld: (key: string, api: unknown) => {
      bridge.exposed[key] = api;
    },
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => {
      bridge.invoked.push(args);
      return Promise.resolve('ok');
    },
    on: () => undefined,
    removeListener: () => undefined,
  },
}));
vi.mock('electron-updater', () => ({ default: { autoUpdater: {} } }));

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

describe('every contract channel is wired end to end', () => {
  it('has a preload wrapper that forwards to ipcRenderer.invoke', async () => {
    await import('../../src/preload/index');
    const api = bridge.exposed.hubble as Record<
      string,
      Record<string, (...a: unknown[]) => unknown>
    >;
    for (const channel of CHANNELS) {
      const [namespace = '', method = ''] = channel.split(':');
      const wrapper = api[namespace]?.[method];
      expect(wrapper, `preload wrapper for ${channel}`).toBeTypeOf('function');
      await wrapper?.('arg');
      expect(bridge.invoked.at(-1)).toEqual([channel, 'arg']);
    }
    expect(
      (api.events as unknown as HubbleApi['events']).onUpdateState(() => undefined),
    ).toBeTypeOf('function');
  });

  it('has a main handler with an argument schema', () => {
    const channels: string[] = [];
    registerIpc(
      { handle: (channel: string) => void channels.push(channel) },
      compose('unused', {
        cipher: new FakeCipher(),
        updater: new FakeUpdater(),
      }),
      () => true,
    );
    expect(channels.sort()).toEqual([...CHANNELS].sort());
    expect(Object.keys(ipcArgSchemas).sort()).toEqual([...CHANNELS].sort());
  });
});

describe('IPC through compose()', () => {
  let dir: string;
  let server: TestServer;
  let files: FakeFileDialogs;
  let listeners: Map<string, Listener>;

  /** Invokes a registered handler the way ipcMain does: a sync throw becomes a rejection. */
  const call = (channel: Channel, ...args: unknown[]): Promise<unknown> =>
    new Promise((resolve) => {
      const listener = listeners.get(channel);
      if (!listener) throw new Error(`no handler for ${channel}`);
      const event = { senderFrame: { url: 'file:///app' } } as unknown as IpcMainInvokeEvent;
      resolve(listener(event, ...args));
    });

  beforeAll(async () => {
    server = await startTestServer();
  });
  afterAll(async () => {
    await server.close();
  });
  beforeEach(async (context) => {
    dir = await mkdtemp(join(tmpdir(), 'hubble-ipc-'));
    context.onTestFinished(() => rm(dir, { recursive: true, force: true }));
    files = new FakeFileDialogs();
    listeners = new Map();
    const services = compose(dir, {
      appInfo: { version: '1.0.0', platform: 'test' },
      cipher: new FakeCipher(),
      updater: new FakeUpdater(),
      isPackaged: false,
      files: files as unknown as ReturnType<typeof compose>['files'],
    });
    registerIpc({ handle: (c: string, l: Listener) => void listeners.set(c, l) }, services);
  });

  it('saves and lists projects, environments and settings; results pass their schemas', async () => {
    const project = makeProject({ items: [makeRequest()] });
    const env = makeEnvironment({ color: '#00ff00' });
    expect(await call('workspace:save', project)).toBeUndefined();
    expect(await call('env:save', env)).toBeUndefined();

    expect(projectSchema.array().parse(await call('workspace:list'))).toEqual([project]);
    expect(environmentSchema.array().parse(await call('env:list'))).toEqual([env]);
    expect(
      settingsSchema.parse(await call('settings:update', { activeEnvironmentId: env.id })),
    ).toMatchObject({ activeEnvironmentId: env.id });
    expect(settingsSchema.parse(await call('settings:get')).activeEnvironmentId).toBe(env.id);

    await call('workspace:delete', project.id);
    await call('env:delete', env.id);
    expect(await call('workspace:list')).toEqual([]);
    expect(await call('env:list')).toEqual([]);
  });

  it('sends a request to a real server with the active environment applied', async () => {
    const env = makeEnvironment({
      variables: [{ key: 'base', value: server.url, secret: false, enabled: true }],
    });
    await call('env:save', env);
    await call('settings:update', { activeEnvironmentId: env.id });
    const result = (await call('http:send', {
      sendId: 'send-1',
      projectId: 'p',
      request: makeRequest({ url: '{{base}}/status/204' }),
    })) as { status: number };
    expect(result.status).toBe(204);
    expect(await call('http:cancel', 'send-1')).toBeUndefined();
  });

  it('imports, then exports through the file dialog seam', async () => {
    const text = JSON.stringify({ name: 'Imported', values: [] });
    expect(await call('io:inspect', text)).toEqual({ kind: 'postman-environment', conflicts: [] });
    expect(await call('io:import', { text, onConflict: 'replace' })).toMatchObject({
      environments: 1,
    });

    expect(await call('io:exportHubble', { projectId: null, includeSecrets: false })).toBe(
      '/picked/path',
    );
    expect(await call('io:exportPostman', { includeSecrets: false })).toBe('/picked/path');
    expect(await call('http:saveBody', { base64: 'AA==', fileName: 'x.bin' })).toBe('/picked/path');
    expect(files.saved.map((s) => s.file.fileName)).toEqual(['hubble-export.hubble.json', 'x.bin']);
    expect(files.folders[0]?.map((f) => f.fileName)).toEqual(['Imported.postman_environment.json']);
  });

  it('reports app info and the dev update state', async () => {
    expect(await call('app:info')).toEqual({ version: '1.0.0', platform: 'test' });
    expect(await call('updates:getState')).toEqual({ state: 'dev' });
    expect(await call('updates:check')).toBeUndefined();
    expect(await call('updates:install')).toBeUndefined();
  });

  it.each([
    ['workspace:save', [{ ...makeProject(), id: 'bad id' }]],
    ['env:save', [{ id: 'e', name: 'x', variables: 'nope' }]],
    ['settings:update', [{ requestTimeoutMs: 'soon' }]],
    ['http:send', [{ sendId: 's', projectId: 'p', request: { kind: 'request' } }]],
    ['io:import', [{ text: '{}', onConflict: 'merge' }]],
    ['io:exportHubble', [{ projectId: '../x', includeSecrets: false }]],
  ] as const)('rejects invalid %s payloads', async (channel, args) => {
    await expect(call(channel, ...args)).rejects.toThrow(`Invalid arguments for ${channel}`);
  });
});
