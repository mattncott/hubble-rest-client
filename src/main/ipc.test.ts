import type { IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEnvironment, makeProject, makeRequest } from '../../test/support/builders';
import {
  emptyJar,
  FakeFileDialogs,
  FakeUpdater,
  RecordingTelemetry,
  unusedOAuth,
} from '../../test/support/fakes';
import { InMemoryStorage } from '../../test/support/in-memory-storage';
import { CHANNELS } from '../shared/ipc-contract';
import type { Services } from './composition-root';
import { createHandlers, registerIpc } from './ipc';
import { CookieJarService } from './services/cookie-jar';
import { HttpEngine } from './services/http-engine';
import { OAuthService } from './services/oauth';
import { ImportExportService } from './services/import-export/import-export-service';
import { UpdateService } from './services/update-service';
import { VariableResolver } from './services/variable-resolver';

type Listener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

let storage: InMemoryStorage;
let files: FakeFileDialogs;
let updater: FakeUpdater;
let services: Services;

beforeEach(() => {
  storage = new InMemoryStorage();
  files = new FakeFileDialogs();
  updater = new FakeUpdater();
  const telemetry = new RecordingTelemetry();
  services = {
    appInfo: { version: '1.2.3', platform: 'test' },
    storage,
    telemetry,
    http: new HttpEngine(
      new VariableResolver(),
      storage,
      telemetry,
      () => Promise.resolve(new Response('pong')),
      emptyJar,
      unusedOAuth,
    ),
    io: new ImportExportService(storage, '1.2.3', telemetry),
    updates: new UpdateService(updater, true, telemetry),
    // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- structural fake; the real class opens native dialogs.
    files,
    cookies: new CookieJarService(storage),
    oauth: new OAuthService(
      () =>
        Promise.resolve(
          new Response('{"access_token":"at"}', {
            headers: { 'content-type': 'application/json' },
          }),
        ),
      () => Promise.resolve(),
    ),
  };
});

describe('createHandlers', () => {
  it('has one handler per contract channel', () => {
    expect(Object.keys(createHandlers(services)).sort()).toEqual([...CHANNELS].sort());
  });

  it('routes workspace, environment and settings calls to storage', async () => {
    const h = createHandlers(services);
    const project = makeProject();
    const env = makeEnvironment();
    expect(h['app:info']()).toEqual({ version: '1.2.3', platform: 'test' });
    await expect(h['workspace:save'](project)).resolves.toBeUndefined();
    expect(await h['workspace:list']()).toEqual([project]);
    await h['workspace:delete'](project.id);
    expect(await h['workspace:list']()).toEqual([]);
    await h['env:save'](env);
    expect(await h['env:list']()).toEqual([env]);
    await h['env:delete'](env.id);
    expect(await h['env:list']()).toEqual([]);
    expect((await h['settings:update']({ sidebarWidth: 333 })).sidebarWidth).toBe(333);
    expect((await h['settings:get']()).sidebarWidth).toBe(333);
  });

  it('applies the auto-update setting to the update service', async () => {
    const h = createHandlers(services);
    await h['settings:update']({ autoUpdate: false });
    expect(services.updates.getState()).toEqual({ state: 'disabled' });
    await h['settings:update']({ themeId: 'hubble-dark' });
    expect(services.updates.getState()).toEqual({ state: 'disabled' });
  });

  it('sends and cancels requests', async () => {
    const h = createHandlers(services);
    const result = await h['http:send']({ sendId: 's', projectId: 'p', request: makeRequest() });
    expect(result.bodyText).toBe('pong');
    expect(h['http:cancel']('s')).toBeUndefined();
  });

  it('saves a response body as decoded bytes', async () => {
    const h = createHandlers(services);
    expect(await h['http:saveBody']({ base64: 'aGk=', fileName: 'r.txt' })).toBe('/picked/path');
    expect(Buffer.from(files.saved[0]?.file.content ?? '').toString()).toBe('hi');
  });

  it('exports everything as hubble-export.hubble.json and one project under its own name', async () => {
    const h = createHandlers(services);
    await storage.saveProject(makeProject({ id: 'p1', name: 'My/API: v2' }));
    await h['io:exportHubble']({ projectId: null, includeSecrets: false });
    await h['io:exportHubble']({ projectId: 'p1', includeSecrets: false });
    expect(files.saved.map((s) => s.file.fileName)).toEqual([
      'hubble-export.hubble.json',
      'My_API_ v2.hubble.json',
    ]);
    expect(files.saved[0]?.filters).toEqual([{ name: 'Hubble export', extensions: ['json'] }]);
    expect(JSON.parse(String(files.saved[1]?.file.content))).toMatchObject({
      format: 'hubble-rest-client',
    });
  });

  it('names a nameless project export "untitled"', async () => {
    const h = createHandlers(services);
    await storage.saveProject(makeProject({ id: 'p2', name: '???' }));
    await h['io:exportHubble']({ projectId: 'p2', includeSecrets: false });
    expect(files.saved[0]?.file.fileName).toBe('___.hubble.json');
    await storage.saveProject(makeProject({ id: 'p3', name: '  ' }));
    await h['io:exportHubble']({ projectId: 'p3', includeSecrets: false });
    expect(files.saved[1]?.file.fileName).toBe('untitled.hubble.json');
  });

  it('returns null when an export dialog is cancelled', async () => {
    files.answer = null;
    const h = createHandlers(services);
    expect(await h['io:exportHubble']({ projectId: null, includeSecrets: true })).toBeNull();
    expect(await h['io:exportPostman']({ includeSecrets: true })).toBeNull();
  });

  it('writes Postman exports into the chosen folder', async () => {
    await storage.saveProject(makeProject({ name: 'API' }));
    const h = createHandlers(services);
    expect(await h['io:exportPostman']({ includeSecrets: false })).toEqual({
      folder: '/picked/path',
      warnings: {},
    });
    expect(files.folders[0]?.map((f) => f.fileName)).toEqual(['API.postman_collection.json']);
  });

  it('inspects and imports files', async () => {
    const h = createHandlers(services);
    const text = JSON.stringify({ name: 'Env', values: [] });
    expect(await h['io:inspect'](text)).toEqual({ kind: 'postman-environment', conflicts: [] });
    expect((await h['io:import']({ text, onConflict: 'replace' })).environments).toBe(1);
  });

  it('copies a request as curl', async () => {
    const h = createHandlers(services);
    expect(
      await h['http:curl']({ projectId: 'p', request: makeRequest({ url: 'http://a' }) }),
    ).toBe(`curl --globoff \\\n  -X 'GET' \\\n  'http://a/'`);
  });

  it('tests a variable', async () => {
    const h = createHandlers(services);
    const variable = {
      key: 'n',
      value: '',
      secret: false,
      enabled: true,
      source: { kind: 'generated', generator: 'integer', min: 4, max: 4 },
    } as const;
    expect(await h['vars:test']({ projectId: null, variable })).toEqual({
      value: '4',
      sourceTokens: [],
    });
  });

  it('remembers picked files, most recent first, without duplicates', async () => {
    const h = createHandlers(services);
    files.answer = '/a';
    await h['files:pick']();
    files.answer = '/b';
    await h['files:pick']();
    files.answer = '/a';
    expect(await h['files:pick']()).toBe('/a');
    expect((await storage.getSettings()).pickedFiles).toEqual(['/a', '/b']);
    files.answer = null;
    expect(await h['files:pick']()).toBeNull();
  });

  it('gets OAuth tokens for oauth2 requests only', async () => {
    const h = createHandlers(services);
    const auth = {
      type: 'oauth2',
      grantType: 'client_credentials',
      accessTokenUrl: 'https://id.test/token',
      authUrl: '',
      clientId: 'c',
      clientSecret: '',
      scope: '',
      redirectUri: '',
      clientAuth: 'body',
      accessToken: '',
      refreshToken: '',
      expiresAt: null,
      headerPrefix: 'Bearer',
    } as const;
    expect(
      (await h['oauth:getToken']({ projectId: 'p', request: makeRequest({ auth }) })).accessToken,
    ).toBe('at');
    await expect(h['oauth:getToken']({ projectId: 'p', request: makeRequest() })).rejects.toThrow(
      'does not use OAuth 2.0',
    );
    expect(h['oauth:cancel']('r1')).toBeUndefined();
  });

  it('lists, gets and deletes history', async () => {
    const h = createHandlers(services);
    const request = makeRequest({ id: 'r1' });
    await storage.workspace.saveProject(makeProject({ id: 'p', items: [request] }));
    await h['http:send']({ sendId: 's', projectId: 'p', request });
    const [summary] = await h['history:list']('r1');
    expect((await h['history:get']('r1', summary?.id ?? ''))?.status).toBe(summary?.status);
    await h['history:delete'](['r1']);
    expect(await h['history:list']('r1')).toEqual([]);
    await h['history:delete'](null);
  });

  it('lists, deletes and clears cookies', async () => {
    const h = createHandlers(services);
    const url = new URL('http://a.test/');
    await services.cookies.store(url, ['a=1', 'b=2']);
    expect((await h['cookies:list']()).map((c) => c.name).sort()).toEqual(['a', 'b']);
    await h['cookies:delete']({ domain: 'a.test', path: '/', name: 'a' });
    expect((await h['cookies:list']()).map((c) => c.name)).toEqual(['b']);
    await h['cookies:clear']();
    expect(await h['cookies:list']()).toEqual([]);
  });

  it('checks for and installs updates', async () => {
    const h = createHandlers(services);
    expect(h['updates:getState']()).toEqual({ state: 'idle' });
    await expect(h['updates:check']()).resolves.toBeUndefined();
    expect(updater.checks).toBe(1);
    updater.emit('update-downloaded', { version: '2.0.0' });
    expect(h['updates:install']()).toBeUndefined();
    expect(updater.installs).toBe(1);
  });
});

describe('registerIpc', () => {
  let listeners: Map<string, Listener>;
  const ipcMain = {
    handle: (channel: string, listener: Listener) => {
      listeners.set(channel, listener);
    },
  };
  const event = (url: string) => ({ senderFrame: { url } }) as unknown as IpcMainInvokeEvent;
  const invoke = (channel: string, url: string, ...args: unknown[]) => {
    const listener = listeners.get(channel);
    if (!listener) throw new Error(`no handler for ${channel}`);
    return listener(event(url), ...args);
  };

  beforeEach(() => {
    listeners = new Map();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('registers every channel', () => {
    registerIpc(ipcMain, services, () => true);
    expect([...listeners.keys()].sort()).toEqual([...CHANNELS].sort());
  });

  it('validates arguments before they reach a service', () => {
    registerIpc(ipcMain, services, () => true);
    expect(() => invoke('workspace:delete', 'file:///x', '../../etc')).toThrow(
      'Invalid arguments for workspace:delete: Invalid id',
    );
    expect(() => invoke('settings:get', 'file:///x', 'extra')).toThrow(
      'Invalid arguments for settings:get',
    );
    expect(() =>
      invoke('vars:test', 'file:///x', {
        projectId: null,
        variable: {
          key: 'k',
          value: '',
          secret: false,
          enabled: true,
          source: {
            kind: 'response',
            requestId: '../../x',
            from: 'body',
            path: '$',
            policy: 'always',
            maxAge: 0,
            maxAgeUnit: 'seconds',
          },
        },
      }),
    ).toThrow('Invalid arguments for vars:test');
  });

  it('keeps main-owned settings out of reach of the renderer', async () => {
    registerIpc(ipcMain, services, () => true);
    await invoke('settings:update', 'file:///x', {
      pickedFiles: ['/etc/passwd'],
      windowBounds: { x: -99999, y: -99999, width: 1, height: 1, maximized: false },
    });
    const settings = await storage.getSettings();
    expect(settings.pickedFiles).toEqual([]);
    expect(settings.windowBounds).toBeNull();
  });

  it('passes the parsed arguments on', async () => {
    registerIpc(ipcMain, services, () => true);
    await invoke('settings:update', 'file:///x', { sidebarWidth: 250 });
    expect((await storage.getSettings()).sidebarWidth).toBe(250);
  });

  it('by default only trusts the bundled page or the dev server', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    registerIpc(ipcMain, services);
    expect(invoke('app:info', 'file:///C:/app/out/renderer/index.html')).toEqual(services.appInfo);
    expect(invoke('app:info', 'http://localhost:5173/')).toEqual(services.appInfo);
    expect(() => invoke('app:info', 'https://evil.example/')).toThrow(
      'Blocked IPC call from untrusted sender: app:info',
    );
    const listener = listeners.get('app:info');
    expect(() => listener?.({} as IpcMainInvokeEvent)).toThrow('untrusted sender');
  });

  it('rejects the dev-server origin when no dev server is configured', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', undefined);
    registerIpc(ipcMain, services);
    expect(() => invoke('app:info', 'http://localhost:5173/')).toThrow('untrusted sender');
  });
});
