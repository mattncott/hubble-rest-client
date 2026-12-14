/**
 * An old-schema file on disk is migrated when it is loaded. Today CURRENT_SCHEMA_VERSION is 1
 * and no real migration exists yet, so this suite pretends the app is at version 2 with one
 * step, and proves JsonFileStorage runs the hook and writes files at the new version.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JsonFileStorage } from '../../src/main/services/storage/json-file-storage';
import { FakeCipher } from '../support/fakes';

vi.mock('../../src/main/services/storage/migrations', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/services/storage/migrations')>();
  const steps = {
    // v1 → v2: marks the document; JsonFileStorage then reads its `project` as usual.
    1: (doc: Record<string, unknown>) => ({ ...doc, migratedFrom: 1 }),
  };
  return {
    ...real,
    CURRENT_SCHEMA_VERSION: 2,
    migrate: (doc: Record<string, unknown>, kind: Parameters<typeof real.migrate>[1]) =>
      real.migrate(doc, kind, steps, 2),
  };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hubble-migrate-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('schema migration on load', () => {
  it('migrates a v1 project file and re-saves it at v2', async () => {
    const dataDir = join(root, 'data');
    await mkdir(join(dataDir, 'projects'), { recursive: true });
    const v1 = {
      schemaVersion: 1,
      project: {
        id: 'old',
        name: 'From v1',
        variables: [],
        items: [],
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2025-01-01T00:00:00.000Z',
      },
    };
    const file = join(dataDir, 'projects', 'old.json');
    await writeFile(file, JSON.stringify(v1));

    const storage = new JsonFileStorage(dataDir, new FakeCipher());
    const loaded = await storage.getProject('old');
    expect(loaded.name).toBe('From v1');

    await storage.saveProject(loaded);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ schemaVersion: 2 });
  });

  it('refuses a file from a newer app instead of guessing', async () => {
    const dataDir = join(root, 'data');
    await mkdir(dataDir, { recursive: true });
    await writeFile(
      join(dataDir, 'environments.json'),
      JSON.stringify({ schemaVersion: 3, environments: [] }),
    );
    await expect(new JsonFileStorage(dataDir, new FakeCipher()).listEnvironments()).rejects.toThrow(
      /newer than supported/,
    );
  });
});
