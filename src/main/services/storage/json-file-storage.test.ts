/** Error-path and edge-case tests. Round-trips and crash safety live in test/integration. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, variable } from '../../../../test/support/builders';
import { FakeCipher } from '../../../../test/support/fakes';
import { DEFAULT_SETTINGS } from '../../../shared/models';
import { JsonFileStorage } from './json-file-storage';

let root: string;
let dataDir: string;
let storage: JsonFileStorage;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hubble-jfs-'));
  dataDir = join(root, 'data');
  storage = new JsonFileStorage(dataDir, new FakeCipher());
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const write = async (relative: string, content: unknown) => {
  const path = join(dataDir, relative);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('JsonFileStorage edge cases', () => {
  it('refuses ids that are not safe file names', async () => {
    await expect(storage.getProject('../../etc')).rejects.toThrow('Invalid project id');
    await expect(storage.deleteProject('a/b')).rejects.toThrow('Invalid project id');
  });

  it('rejects getProject for a missing file', async () => {
    await expect(storage.getProject('nope')).rejects.toThrow('Project file not found');
  });

  it('surfaces filesystem errors other than "not found"', async () => {
    await write('projects', 'a file where the folder should be');
    await expect(storage.listProjects()).rejects.toThrow();
  });

  it('only reads *.json files from the projects folder', async () => {
    const project = makeProject();
    await storage.saveProject(project);
    await write('projects/notes.txt', 'ignore me');
    expect(await storage.listProjects()).toEqual([project]);
  });

  it('rejects a data file that is not a JSON object', async () => {
    await write('environments.json', [1, 2]);
    await expect(storage.listEnvironments()).rejects.toThrow(
      'environments file is not a JSON object',
    );
  });

  it.each([
    ['unreadable JSON', '{ nope'],
    ['an invalid value', { schemaVersion: 1, settings: { requestTimeoutMs: -5 } }],
    ['a non-object settings entry', { schemaVersion: 1, settings: 5 }],
  ])('falls back to the default settings for %s', async (_label, content) => {
    await write('settings.json', content);
    expect(await storage.getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('fills settings fields missing from an older file with defaults', async () => {
    await write('settings.json', { schemaVersion: 1, settings: { sidebarWidth: 320 } });
    expect(await storage.getSettings()).toEqual({ ...DEFAULT_SETTINGS, sidebarWidth: 320 });
  });

  it('serialises concurrent writes so none are lost', async () => {
    const saves = Array.from({ length: 5 }, (_, i) =>
      storage.updateSettings({ sidebarWidth: 100 + i }),
    );
    await Promise.all(saves);
    expect((await storage.getSettings()).sidebarWidth).toBe(104);
  });

  it('keeps working after a failed operation in the queue', async () => {
    await expect(storage.getProject('missing')).rejects.toThrow();
    await storage.saveProject(makeProject({ id: 'after' }));
    expect((await storage.getProject('after')).id).toBe('after');
  });

  it('decrypts secrets in environment files', async () => {
    const cipher = new FakeCipher();
    await write('environments.json', {
      schemaVersion: 1,
      environments: [
        {
          id: 'e1',
          name: 'Env',
          variables: [
            { ...variable('k', ''), secret: true, value: { $enc: await cipher.encrypt('v') } },
          ],
        },
      ],
    });
    expect((await storage.listEnvironments())[0]?.variables[0]?.value).toBe('v');
  });
});
