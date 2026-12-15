/**
 * The behaviour every `StorageProvider` must have (testing.md §3). Run it against each
 * implementation so swapping storage is safe:
 *
 *   describeStorageContract('JsonFileStorage', async () => ({ provider, cleanup }));
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_HISTORY_ENTRIES } from '../../src/shared/constants';
import { DEFAULT_SETTINGS, type HistoryEntry } from '../../src/shared/models';
import type { StorageProvider } from '../../src/main/services/storage/types';
import { makeEnvironment, makeFolder, makeProject, makeRequest, variable } from './builders';

export interface ProviderHandle {
  provider: StorageProvider;
  cleanup?: () => Promise<void>;
}

export function describeStorageContract(
  name: string,
  makeProvider: () => Promise<ProviderHandle>,
): void {
  describe(`StorageProvider contract: ${name}`, () => {
    let handle: ProviderHandle;
    let storage: StorageProvider;

    beforeEach(async () => {
      handle = await makeProvider();
      storage = handle.provider;
    });

    afterEach(async () => {
      await handle.cleanup?.();
    });

    describe('workspace', () => {
      it('starts empty', async () => {
        expect(await storage.workspace.listProjects()).toEqual([]);
      });

      it('returns a saved project unchanged, including nested items and secrets', async () => {
        const project = makeProject({
          variables: [variable('token', 's3cret', { secret: true }), variable('host', 'x')],
          items: [
            makeFolder([
              makeRequest({
                auth: { type: 'bearer', token: 'abc', prefix: 'Token' },
                body: { type: 'json', text: '{"a":1}' },
                docs: 'notes',
              }),
            ]),
            makeRequest({ body: { type: 'unsupported', original: { mode: 'weird' } } }),
            makeRequest({ auth: { type: 'basic', username: 'u', password: 'p' } }),
            makeRequest({ auth: { type: 'apikey', key: 'X-Key', value: 'k', addTo: 'query' } }),
            makeRequest({
              auth: {
                type: 'oauth2',
                grantType: 'authorization_code',
                accessTokenUrl: 'https://id.test/token',
                authUrl: 'https://id.test/auth',
                clientId: 'cid',
                clientSecret: 'cs',
                scope: 'read',
                redirectUri: 'http://127.0.0.1:53682/callback',
                clientAuth: 'header',
                accessToken: 'at',
                refreshToken: 'rt',
                expiresAt: 123,
                headerPrefix: 'Bearer',
              },
              body: {
                type: 'multipart',
                fields: [{ key: 'f', value: '/x', kind: 'file', enabled: true }],
              },
            }),
          ],
        });
        await storage.workspace.saveProject(project);
        expect(await storage.workspace.getProject(project.id)).toEqual(project);
        expect(await storage.workspace.listProjects()).toEqual([project]);
      });

      it('lists projects oldest first', async () => {
        const newer = makeProject({ createdAt: '2026-03-01T00:00:00.000Z' });
        const older = makeProject({ createdAt: '2026-01-01T00:00:00.000Z' });
        await storage.workspace.saveProject(newer);
        await storage.workspace.saveProject(older);
        const ids = (await storage.workspace.listProjects()).map((p) => p.id);
        expect(ids).toEqual([older.id, newer.id]);
      });

      it('replaces a project saved again with the same id', async () => {
        const project = makeProject({ name: 'Before' });
        await storage.workspace.saveProject(project);
        await storage.workspace.saveProject({ ...project, name: 'After' });
        const all = await storage.workspace.listProjects();
        expect(all.map((p) => p.name)).toEqual(['After']);
      });

      it('hands out copies, so mutating a result does not change storage', async () => {
        const project = makeProject({ name: 'Original' });
        await storage.workspace.saveProject(project);
        const read = await storage.workspace.getProject(project.id);
        read.name = 'Mutated';
        expect((await storage.workspace.getProject(project.id)).name).toBe('Original');
      });

      it('rejects getProject for an unknown id', async () => {
        await expect(storage.workspace.getProject('missing')).rejects.toThrow();
      });

      it('rejects an invalid project', async () => {
        const bad = makeProject({ id: '../escape' });
        await expect(async () => storage.workspace.saveProject(bad)).rejects.toThrow();
      });

      it('says whether a saved project holds a request, nested or not', async () => {
        const nested = makeRequest();
        const project = makeProject({ items: [makeRequest(), makeFolder([nested])] });
        await storage.workspace.saveProject(project);
        expect(await storage.workspace.hasRequest(project.id, nested.id)).toBe(true);
        expect(await storage.workspace.hasRequest(project.id, 'other')).toBe(false);
        expect(await storage.workspace.hasRequest('missing', nested.id)).toBe(false);
      });

      it('deletes projects, and deleting an unknown id is a no-op', async () => {
        const project = makeProject();
        await storage.workspace.saveProject(project);
        await storage.workspace.deleteProject(project.id);
        await storage.workspace.deleteProject('never-existed');
        expect(await storage.workspace.listProjects()).toEqual([]);
      });
    });

    describe('environments', () => {
      it('upserts by id, keeping insertion order', async () => {
        const a = makeEnvironment({ name: 'A' });
        const b = makeEnvironment({ name: 'B', color: '#112233' });
        await storage.environments.saveEnvironment(a);
        await storage.environments.saveEnvironment(b);
        await storage.environments.saveEnvironment({
          ...a,
          name: 'A2',
          variables: [variable('k', 'v', { secret: true })],
        });
        const all = await storage.environments.listEnvironments();
        expect(all).toEqual([
          { ...a, name: 'A2', variables: [variable('k', 'v', { secret: true })] },
          b,
        ]);
      });

      it('deletes by id', async () => {
        const env = makeEnvironment();
        await storage.environments.saveEnvironment(env);
        await storage.environments.deleteEnvironment(env.id);
        expect(await storage.environments.listEnvironments()).toEqual([]);
      });

      it('rejects an invalid environment', async () => {
        const bad = makeEnvironment({ color: 'red' });
        await expect(async () => storage.environments.saveEnvironment(bad)).rejects.toThrow();
      });
    });

    describe('history', () => {
      const entry = (id: string): HistoryEntry => ({
        id,
        timestamp: '2026-01-01T00:00:00.000Z',
        method: 'GET',
        url: '{{base}}/x',
        status: 200,
        statusText: 'OK',
        headers: [['content-type', 'text/plain']],
        contentType: 'text/plain',
        bodyText: 'hi',
        sizeBytes: 2,
        timeMs: 5,
        truncated: false,
      });

      it('starts empty and lists newest first', async () => {
        expect(await storage.history.listHistory('r1')).toEqual([]);
        await storage.history.addHistory('r1', entry('a'));
        await storage.history.addHistory('r1', entry('b'));
        expect((await storage.history.listHistory('r1')).map((e) => e.id)).toEqual(['b', 'a']);
      });

      it('lists summaries and gets one full entry by id', async () => {
        await storage.history.addHistory('r1', { ...entry('a'), error: 'down' });
        expect(await storage.history.listHistory('r1')).toEqual([
          {
            id: 'a',
            timestamp: entry('a').timestamp,
            method: entry('a').method,
            url: '{{base}}/x',
            status: 200,
            statusText: 'OK',
            sizeBytes: 2,
            timeMs: 5,
            error: 'down',
          },
        ]);
        expect(await storage.history.getHistoryEntry('r1', 'a')).toEqual({
          ...entry('a'),
          error: 'down',
        });
        expect(await storage.history.getHistoryEntry('r1', 'b')).toBeNull();
        expect(await storage.history.getHistoryEntry('r2', 'a')).toBeNull();
      });

      it(`keeps only the newest ${String(MAX_HISTORY_ENTRIES)}`, async () => {
        for (let i = 0; i <= MAX_HISTORY_ENTRIES; i++) {
          await storage.history.addHistory('r1', entry(`e${String(i)}`));
        }
        const list = await storage.history.listHistory('r1');
        expect(list).toHaveLength(MAX_HISTORY_ENTRIES);
        expect(list[0]?.id).toBe(`e${String(MAX_HISTORY_ENTRIES)}`);
      });

      it('deletes per request and all at once', async () => {
        await storage.history.addHistory('r1', entry('a'));
        await storage.history.addHistory('r2', entry('b'));
        await storage.history.deleteHistory(['r1']);
        expect(await storage.history.listHistory('r1')).toEqual([]);
        expect(await storage.history.listHistory('r2')).toHaveLength(1);
        await storage.history.deleteHistory(null);
        expect(await storage.history.listHistory('r2')).toEqual([]);
      });

      it('rejects an invalid entry', async () => {
        await expect(async () =>
          storage.history.addHistory('r1', { ...entry('../x') }),
        ).rejects.toThrow();
      });
    });

    describe('cookies', () => {
      it('round-trips stored cookies', async () => {
        expect(await storage.cookies.loadCookies()).toEqual([]);
        const cookies = [{ key: 'sid', value: 's3cret', domain: 'a.test', path: '/' }];
        await storage.cookies.saveCookies(cookies);
        expect(await storage.cookies.loadCookies()).toEqual(cookies);
      });
    });

    describe('settings', () => {
      it('starts with the defaults', async () => {
        expect(await storage.settings.getSettings()).toEqual(DEFAULT_SETTINGS);
      });

      it('merges a patch and returns the result', async () => {
        const result = await storage.settings.updateSettings({ requestTimeoutMs: 5000 });
        expect(result).toEqual({ ...DEFAULT_SETTINGS, requestTimeoutMs: 5000 });
        await storage.settings.updateSettings({ themeId: 'other' });
        expect(await storage.settings.getSettings()).toEqual({
          ...DEFAULT_SETTINGS,
          requestTimeoutMs: 5000,
          themeId: 'other',
        });
      });

      it('rejects an invalid patch and keeps the old value', async () => {
        await expect(storage.settings.updateSettings({ requestPaneRatio: 2 })).rejects.toThrow();
        expect((await storage.settings.getSettings()).requestPaneRatio).toBe(
          DEFAULT_SETTINGS.requestPaneRatio,
        );
      });
    });
  });
}
