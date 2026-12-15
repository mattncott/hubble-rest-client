import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../test/support/builders';
import { FakeCipher, FakeUpdater, RecordingTelemetry } from '../../test/support/fakes';
import { InMemoryStorage } from '../../test/support/in-memory-storage';
import { compose, openHttpUrl } from './composition-root';
import { FileDialogs } from './services/file-dialogs';
import { JsonFileStorage } from './services/storage/json-file-storage';

const fakeUpdater = vi.hoisted(() => ({
  autoDownload: false,
  autoInstallOnAppQuit: false,
  on: () => undefined,
}));

const opened = vi.hoisted((): string[] => []);
vi.mock('electron', () => ({
  app: { getVersion: () => '7.7.7', isPackaged: false },
  shell: {
    openExternal: (url: string) => {
      opened.push(url);
      return Promise.resolve();
    },
  },
  safeStorage: {},
  BrowserWindow: {},
  dialog: {},
}));
vi.mock('electron-updater', () => ({ default: { autoUpdater: fakeUpdater } }));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hubble-compose-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('compose', () => {
  it('builds the real services from Electron defaults', () => {
    const services = compose(dir);
    expect(services.appInfo).toEqual({ version: '7.7.7', platform: process.platform });
    expect(services.storage).toBeInstanceOf(JsonFileStorage);
    expect(services.files).toBeInstanceOf(FileDialogs);
    expect(services.updates.getState()).toEqual({ state: 'dev' });
  });

  it('stores data under <userData>/data', async () => {
    const services = compose(dir, { cipher: new FakeCipher() });
    await services.storage.workspace.saveProject(makeProject({ id: 'p1' }));
    expect(await readdir(join(dir, 'data', 'projects'))).toEqual(['p1.json']);
  });

  it('wires overrides through to the services that use them', async () => {
    const storage = new InMemoryStorage();
    const telemetry = new RecordingTelemetry();
    const updater = new FakeUpdater();
    const services = compose(dir, {
      appInfo: { version: '1.0.0', platform: 'test' },
      storage,
      telemetry,
      updater,
      isPackaged: true,
      fetch: () => Promise.resolve(new Response('hi')),
    });

    expect(services.storage).toBe(storage);
    expect(services.telemetry).toBe(telemetry);
    expect(services.updates.getState()).toEqual({ state: 'idle' });
    expect(updater.autoDownload).toBe(true);

    const result = await services.http.send({
      sendId: 's',
      projectId: 'p',
      request: makeRequest({ url: 'http://x.test' }),
    });
    expect(result.bodyText).toBe('hi');
    expect(telemetry.events[0]?.event).toBe('request_sent');

    expect(JSON.parse((await services.io.exportHubble(null, false)).content)).toMatchObject({
      appVersion: '1.0.0',
    });
  });
});

describe('openHttpUrl', () => {
  it('opens only http and https URLs in the system browser', async () => {
    await openHttpUrl('https://id.test/login');
    expect(opened).toEqual(['https://id.test/login']);
    await expect(openHttpUrl('file:///etc/passwd')).rejects.toThrow('Refusing to open a file: URL');
    await expect(openHttpUrl('javascript:alert(1)')).rejects.toThrow('Refusing');
    expect(opened).toHaveLength(1);
  });
});
