import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonFileStorage } from '../../src/main/services/storage/json-file-storage';
import { makeEnvironment, makeProject, makeRequest, variable } from '../support/builders';
import { FakeCipher } from '../support/fakes';

let root: string;
let dataDir: string;
let cipher: FakeCipher;

const open = () => new JsonFileStorage(dataDir, cipher);
const projectFile = (id: string) => join(dataDir, 'projects', `${id}.json`);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hubble-storage-'));
  dataDir = join(root, 'data');
  cipher = new FakeCipher();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('JsonFileStorage on a real filesystem', () => {
  it('save → new instance → reload gives equal data', async () => {
    const project = makeProject({
      variables: [variable('key', 'secret-value', { secret: true })],
      items: [makeRequest({ auth: { type: 'bearer', token: 'tok' } })],
    });
    const env = makeEnvironment({ variables: [variable('pw', 'hunter2', { secret: true })] });
    const first = open();
    await first.saveProject(project);
    await first.saveEnvironment(env);
    await first.updateSettings({
      sidebarWidth: 300,
      openTabs: [{ requestId: 'r', projectId: 'p' }],
    });

    const second = open();
    expect(await second.listProjects()).toEqual([project]);
    expect(await second.listEnvironments()).toEqual([env]);
    expect((await second.getSettings()).sidebarWidth).toBe(300);
  });

  it('writes one file per project plus environments.json and settings.json, each versioned', async () => {
    const storage = open();
    const project = makeProject();
    await storage.saveProject(project);
    await storage.saveEnvironment(makeEnvironment());
    await storage.updateSettings({ themeId: 'hubble-dark' });

    expect((await readdir(dataDir)).sort()).toEqual([
      'environments.json',
      'projects',
      'settings.json',
    ]);
    expect(await readdir(join(dataDir, 'projects'))).toEqual([`${project.id}.json`]);
    for (const file of [projectFile(project.id), join(dataDir, 'settings.json')]) {
      expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ schemaVersion: 1 });
    }
  });

  describe('crash safety', () => {
    it('leaves no temp files behind after a successful write', async () => {
      const storage = open();
      const project = makeProject();
      await storage.saveProject(project);
      await storage.saveProject({ ...project, name: 'again' });
      expect(await readdir(join(dataDir, 'projects'))).toEqual([`${project.id}.json`]);
    });

    it('ignores a temp file left by a write that crashed before the rename', async () => {
      const storage = open();
      const project = makeProject({ name: 'Intact' });
      await storage.saveProject(project);
      await writeFile(`${projectFile(project.id)}.0000.tmp`, '{"half-writ');

      expect(await open().listProjects()).toEqual([project]);
    });

    it('keeps the old file when a save fails part-way', async () => {
      const storage = open();
      const project = makeProject({ name: 'Old' });
      await storage.saveProject(project);
      const before = await readFile(projectFile(project.id), 'utf8');

      cipher.encrypt = () => Promise.reject(new Error('keyring locked'));
      const update = { ...project, name: 'New', variables: [variable('s', 'x', { secret: true })] };
      await expect(storage.saveProject(update)).rejects.toThrow('keyring locked');

      expect(await readFile(projectFile(project.id), 'utf8')).toBe(before);
      expect(await readdir(join(dataDir, 'projects'))).toEqual([`${project.id}.json`]);
    });

    it('cleans up the temp file when the rename fails', async () => {
      const storage = open();
      const project = makeProject();
      // A non-empty directory where the file should go makes the rename fail on every OS.
      await mkdir(join(projectFile(project.id), 'blocker'), { recursive: true });

      await expect(storage.saveProject(project)).rejects.toThrow();
      expect(await readdir(join(dataDir, 'projects'))).toEqual([`${project.id}.json`]);
    });
  });

  describe('secrets at rest', () => {
    const secretProject = () =>
      makeProject({
        variables: [variable('apiKey', 'PLAINTEXT-KEY', { secret: true }), variable('host', 'h')],
        items: [makeRequest({ auth: { type: 'bearer', token: 'PLAINTEXT-TOKEN' } })],
      });

    it('encrypts secret variables and bearer tokens on disk', async () => {
      const storage = open();
      const project = secretProject();
      const env = makeEnvironment({
        variables: [variable('pw', 'PLAINTEXT-PW', { secret: true })],
      });
      await storage.saveProject(project);
      await storage.saveEnvironment(env);

      const projectText = await readFile(projectFile(project.id), 'utf8');
      const envText = await readFile(join(dataDir, 'environments.json'), 'utf8');
      expect(projectText).not.toContain('PLAINTEXT');
      expect(envText).not.toContain('PLAINTEXT');
      expect(projectText).toContain('"$enc"');
      expect(projectText).toContain('"value": "h"'); // Non-secret values stay readable.
      expect(await open().getProject(project.id)).toEqual(project);
    });

    it('falls back to $plain and reports secretsEncrypted=false without a keyring', async () => {
      cipher.available = false;
      const storage = open();
      const project = secretProject();
      await storage.saveProject(project);

      const onDisk = await readFile(projectFile(project.id), 'utf8');
      expect(onDisk).toContain('"$plain": "PLAINTEXT-KEY"');
      expect(await open().getProject(project.id)).toEqual(project);
      expect((await storage.getSettings()).secretsEncrypted).toBe(false);
      expect((await storage.updateSettings({ autoUpdate: false })).secretsEncrypted).toBe(false);
    });

    it('keeps an imported unsupported body that contains a {"$plain": …} object', async () => {
      const original = { mode: 'graphql', graphql: { $plain: 'query { me }' } };
      const project = makeProject({
        items: [makeRequest({ body: { type: 'unsupported', original } })],
      });
      await open().saveProject(project);
      expect(await open().getProject(project.id)).toEqual(project);
    });

    it('still lists a project whose unsupported body contains a {"$enc": …} object', async () => {
      const project = makeProject({
        items: [
          makeRequest({
            body: { type: 'unsupported', original: { mode: 'file', file: { $enc: 'abc' } } },
          }),
        ],
      });
      await open().saveProject(project);
      expect(await open().listProjects()).toEqual([project]);
    });
  });

  it('skips an unreadable project file without deleting it', async () => {
    const storage = open();
    const good = makeProject();
    await storage.saveProject(good);
    await writeFile(join(dataDir, 'projects', 'broken.json'), '{ not json');

    expect(await storage.listProjects()).toEqual([good]);
    expect(await readFile(join(dataDir, 'projects', 'broken.json'), 'utf8')).toBe('{ not json');
  });
});
