/**
 * The real `compose()` output called through the registered IPC handlers (testing.md §3),
 * plus the check that every contract channel has a preload wrapper and a main handler (§4).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IpcMainInvokeEvent } from 'electron';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { compose } from '../../src/main/composition-root';
import { registerIpc } from '../../src/main/ipc';
import { CHANNELS, type Channel, type HubbleApi } from '../../src/shared/ipc-contract';
import type {
  CookieInfo,
  HistorySummary,
  OAuth2Auth,
  OAuthTokens,
  RequestDefinition,
  ResponseResult,
  Settings,
} from '../../src/shared/models';
import {
  environmentSchema,
  historyEntrySchema,
  ipcArgSchemas,
  projectSchema,
  settingsSchema,
} from '../../src/shared/schemas';
import { makeEnvironment, makeProject, makeRequest } from '../support/builders';
import { FakeCipher, FakeFileDialogs, FakeUpdater } from '../support/fakes';
import { startTestServer, type EchoBody, type TestServer } from '../support/test-server';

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

  it('sends a source request for a from-response variable, recording it in its history', async () => {
    const source = makeRequest({ id: 'source', name: 'Source', url: `${server.url}/echo?v=1` });
    const project = makeProject({
      id: 'p',
      items: [source],
      variables: [
        {
          key: 'm',
          value: '',
          secret: false,
          enabled: true,
          source: {
            kind: 'response',
            requestId: 'source',
            from: 'body',
            path: '$.url',
            policy: 'expired',
            maxAge: 1,
            maxAgeUnit: 'hours',
          },
        },
      ],
    });
    await call('workspace:save', project);
    const result = (await call('http:send', {
      sendId: 'send-1',
      projectId: 'p',
      request: makeRequest({
        url: `${server.url}/echo`,
        headers: [{ key: 'X-From', value: '{{m}}', enabled: true }],
      }),
      withCurl: true,
    })) as ResponseResult;
    expect((JSON.parse(result.bodyText) as EchoBody).headers['x-from']).toBe('/echo?v=1');
    expect(result.curl).toContain(`-H 'X-From: /echo?v=1'`);
    const history = (await call('history:list', 'source')) as HistorySummary[];
    expect(history).toHaveLength(1);
    expect(await call('vars:test', { projectId: 'p', variable: project.variables[0] })).toEqual({
      value: '/echo?v=1',
      sourceTokens: [],
    });
    expect((await call('history:list', 'source')) as HistorySummary[]).toHaveLength(1);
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
    expect(await call('io:exportPostman', { includeSecrets: false })).toEqual({
      folder: '/picked/path',
      warnings: {},
    });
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

  describe('phase 2 channels', () => {
    const send = (request: RequestDefinition) =>
      call('http:send', { sendId: 's', projectId: 'p', request }) as Promise<ResponseResult>;

    it('files:pick allows exactly the picked file; settings:update cannot add paths', async () => {
      const picked = join(dir, 'picked.bin');
      const other = join(dir, 'other.bin');
      await writeFile(picked, 'PICKED');
      await writeFile(other, 'OTHER');
      const binary = (filePath: string) =>
        makeRequest({
          method: 'PUT',
          url: `${server.url}/echo`,
          body: { type: 'binary', filePath },
        });

      expect((await send(binary(picked))).error).toContain('File not allowed');
      files.answer = picked;
      expect(await call('files:pick')).toBe(picked);
      const echo = JSON.parse((await send(binary(picked))).bodyText) as EchoBody;
      expect(echo.body).toBe('PICKED');

      // Cancelling the dialog records nothing; a renderer patch of pickedFiles is dropped.
      files.answer = null;
      expect(await call('files:pick')).toBeNull();
      const settings = (await call('settings:update', {
        pickedFiles: [other],
        secretsEncrypted: false,
      })) as Settings;
      expect(settings.pickedFiles).toEqual([picked]);
      expect(settings.secretsEncrypted).toBe(true);
      expect((await send(binary(other))).error).toContain(`File not allowed: ${other}`);
    });

    it('http:curl returns the resolved request as a curl command', async () => {
      const curl = await call('http:curl', {
        projectId: 'p',
        request: makeRequest({
          method: 'POST',
          url: `${server.url}/echo`,
          body: { type: 'json', text: "{'x'}" },
        }),
      });
      expect(curl).toBe(
        `curl --globoff \\\n  -X 'POST' \\\n  '${server.url}/echo' \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '{'\\''x'\\''}'`,
      );
    });

    it('history:list, history:get and history:delete', async () => {
      const request = makeRequest({ url: `${server.url}/status/202` });
      // History is kept for saved requests; history:list waits for the background write.
      await call('workspace:save', makeProject({ id: 'p', items: [request] }));
      await send(request);
      const list = (await call('history:list', request.id)) as HistorySummary[];
      expect(list.map((e) => e.status)).toEqual([202]);
      // The list carries no headers or bodies; one entry is fetched in full on demand.
      expect(list[0]).not.toHaveProperty('headers');
      expect(list[0]).not.toHaveProperty('bodyText');
      const entry = historyEntrySchema.parse(
        await call('history:get', request.id, list[0]?.id ?? ''),
      );
      expect(entry).toMatchObject({ status: 202, bodyText: 'status 202' });
      expect(await call('history:get', request.id, 'gone')).toBeNull();
      expect(await call('history:delete', null)).toBeUndefined();
      expect(await call('history:list', request.id)).toEqual([]);
    });

    it('cookies:list never returns values; cookies:delete and cookies:clear', async () => {
      const set = (c: string) =>
        send(makeRequest({ url: `${server.url}/set-cookie?c=${encodeURIComponent(c)}` }));
      await set('a=VALUE-A; Path=/');
      await set('b=VALUE-B; Path=/');
      const list = (await call('cookies:list')) as CookieInfo[];
      expect(list.map((c) => c.name).sort()).toEqual(['a', 'b']);
      expect(JSON.stringify(list)).not.toContain('VALUE');

      await call('cookies:delete', { domain: '127.0.0.1', path: '/', name: 'a' });
      expect(((await call('cookies:list')) as CookieInfo[]).map((c) => c.name)).toEqual(['b']);
      await call('cookies:clear');
      expect(await call('cookies:list')).toEqual([]);
    });

    it('oauth:getToken resolves variables and runs the flow; refuses other auth types', async () => {
      const env = makeEnvironment({
        variables: [{ key: 'idp', value: server.url, secret: false, enabled: true }],
      });
      await call('env:save', env);
      await call('settings:update', { activeEnvironmentId: env.id });
      const auth: OAuth2Auth = {
        type: 'oauth2',
        grantType: 'client_credentials',
        accessTokenUrl: '{{idp}}/oauth/token',
        authUrl: '',
        clientId: 'cid',
        clientSecret: 'csecret',
        scope: '',
        redirectUri: '',
        clientAuth: 'body',
        accessToken: '',
        refreshToken: '',
        expiresAt: null,
        headerPrefix: 'Bearer',
      };
      const tokens = (await call('oauth:getToken', {
        projectId: 'p',
        request: makeRequest({ auth }),
      })) as OAuthTokens;
      expect(tokens.accessToken).toMatch(/^at-/);
      await expect(
        call('oauth:getToken', { projectId: 'p', request: makeRequest() }),
      ).rejects.toThrow('The request does not use OAuth 2.0');
      expect(await call('oauth:cancel', 'r1')).toBeUndefined();
    });

    it.each([
      ['http:curl', [{ projectId: 'p', request: { ...makeRequest(), method: 'GET POST' } }]],
      [
        'http:send',
        [
          {
            sendId: 's',
            projectId: 'p',
            request: makeRequest({ body: { type: 'raw', language: 'sql', text: '' } } as never),
          },
        ],
      ],
      [
        'http:send',
        [
          {
            sendId: 's',
            projectId: 'p',
            request: makeRequest({
              auth: { type: 'apikey', key: 'k', value: 'v', addTo: 'cookie' },
            } as never),
          },
        ],
      ],
      [
        'http:send',
        [
          {
            sendId: 's',
            projectId: 'p',
            request: makeRequest({ body: { type: 'binary', filePath: 'x'.repeat(5000) } }),
          },
        ],
      ],
      ['oauth:getToken', [{ projectId: '../p', request: makeRequest() }]],
      ['oauth:cancel', []],
      ['oauth:cancel', ['../r1']],
      ['oauth:cancel', ['r1', 'extra']],
      ['files:pick', ['C:\\Windows\\win.ini']],
      ['history:list', ['../../settings']],
      ['history:get', ['r1']],
      ['history:get', ['../../settings', 'h1']],
      ['history:get', ['r1', '../h1']],
      ['history:delete', [['ok', 'bad id']]],
      ['history:delete', [undefined]],
      ['cookies:delete', [{ domain: 'a.test', path: '/' }]],
      ['cookies:list', [1]],
      ['cookies:clear', [true]],
    ] as const)('rejects invalid %s payloads (%#)', async (channel, args) => {
      await expect(call(channel, ...args)).rejects.toThrow(`Invalid arguments for ${channel}`);
    });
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
