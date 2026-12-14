/**
 * The behaviour every `StorageProvider` must have (testing.md §3). Run it against each
 * implementation so swapping storage is safe:
 *
 *   describeStorageContract('JsonFileStorage', async () => ({ provider, cleanup }));
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/models';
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
            makeRequest({ body: { type: 'unsupported', original: { mode: 'formdata' } } }),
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
