/** Error-path and edge-case tests. Round-trips and crash safety live in test/integration. */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFolder, makeProject, makeRequest, variable } from '../../../../test/support/builders';
import { FakeCipher } from '../../../../test/support/fakes';
import { DEFAULT_SETTINGS, type Folder } from '../../../shared/models';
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

describe('JsonFileStorage secrets at rest', () => {
  it('seals every auth credential and cookie values, and reads them back', async () => {
    const project = makeProject({
      id: 'p1',
      items: [
        makeRequest({ auth: { type: 'basic', username: 'user1', password: 'pw-SECRET' } }),
        makeRequest({ auth: { type: 'apikey', key: 'k', value: 'key-SECRET', addTo: 'header' } }),
        makeRequest({
          auth: {
            type: 'oauth2',
            grantType: 'client_credentials',
            accessTokenUrl: 'u',
            authUrl: '',
            clientId: 'cid',
            clientSecret: 'cs-SECRET',
            scope: '',
            redirectUri: '',
            clientAuth: 'header',
            accessToken: 'at-SECRET',
            refreshToken: 'rt-SECRET',
            expiresAt: null,
            headerPrefix: 'Bearer',
          },
        }),
      ],
    });
    await storage.saveProject(project);
    await storage.saveCookies([{ key: 'sid', value: 'cookie-SECRET', domain: 'a.test' }]);
    const onDisk =
      (await readFile(join(dataDir, 'projects', 'p1.json'), 'utf8')) +
      (await readFile(join(dataDir, 'cookies.json'), 'utf8'));
    expect(onDisk).not.toContain('SECRET');
    expect(onDisk).toContain('user1');
    expect(await storage.getProject('p1')).toEqual(project);
    expect(await storage.loadCookies()).toEqual([
      { key: 'sid', value: 'cookie-SECRET', domain: 'a.test' },
    ]);
  });

  it('reads no cookies or history when the files are missing or malformed', async () => {
    expect(await storage.loadCookies()).toEqual([]);
    await write('cookies.json', { schemaVersion: 1, cookies: 'nope' });
    expect(await storage.loadCookies()).toEqual([]);
    await expect(storage.listHistory('../x')).rejects.toThrow('Invalid request id');
  });
});

describe('JsonFileStorage dynamic variables', () => {
  it('stores variable sources, sealing a secret value, and loads older variables as static', async () => {
    const dynamic = variable('token', 'fallback-SECRET', {
      secret: true,
      source: {
        kind: 'response',
        requestId: 'r1',
        from: 'body',
        path: '$.token',
        policy: 'never',
        maxAge: 0,
        maxAgeUnit: 'seconds',
      },
    });
    await storage.saveProject(makeProject({ id: 'p1', variables: [dynamic] }));
    const onDisk = await readFile(join(dataDir, 'projects', 'p1.json'), 'utf8');
    expect(onDisk).not.toContain('fallback-SECRET');
    expect(onDisk).toContain('$.token');
    expect((await storage.getProject('p1')).variables).toEqual([dynamic]);

    await write('environments.json', {
      schemaVersion: 1,
      environments: [
        {
          id: 'e1',
          name: 'Old',
          variables: [{ key: 'a', value: 'b', secret: false, enabled: true }],
        },
      ],
    });
    const [env] = await storage.listEnvironments();
    expect(env?.variables[0]?.source).toBeUndefined();
  });

  it('rejects a stored source with an unsafe request id', async () => {
    await write('environments.json', {
      schemaVersion: 1,
      environments: [
        {
          id: 'e1',
          name: 'Bad',
          variables: [
            {
              key: 'a',
              value: '',
              secret: false,
              enabled: true,
              source: {
                kind: 'response',
                requestId: '../x',
                from: 'body',
                path: '$',
                policy: 'always',
                maxAge: 0,
                maxAgeUnit: 'seconds',
              },
            },
          ],
        },
      ],
    });
    await expect(storage.listEnvironments()).rejects.toThrow();
  });
});

describe('JsonFileStorage history bodies and cookie discard', () => {
  const entry = {
    id: 'h1',
    timestamp: '2026-01-01T00:00:00.000Z',
    method: 'GET',
    url: 'x',
    status: 200,
    statusText: 'OK',
    headers: [],
    bodyText: '',
    contentType: '',
    sizeBytes: 0,
    timeMs: 1,
    truncated: false,
  };

  it('reads plain-text bodies written before they were sealed', async () => {
    await write('history/r1.json', { schemaVersion: 1, entries: [{ ...entry, bodyText: 'old' }] });
    expect((await storage.getHistoryEntry('r1', 'h1'))?.bodyText).toBe('old');
  });

  it.each([
    ['invalid JSON', '{ nope'],
    ['not a list', { schemaVersion: 1, entries: 'nope' }],
    ['an invalid entry', { schemaVersion: 1, entries: [7] }],
  ])('moves a history file with %s aside and starts over', async (_, content) => {
    await write('history/r1.json', content);
    // A sealed body is only read when its entry is opened.
    expect(await storage.getHistoryEntry('r1', 'h1')).toBeNull();
    expect(await storage.listHistory('r1')).toEqual([]);
    const files = await readdir(join(dataDir, 'history'));
    expect(files.filter((f) => f.endsWith('.bad'))).toHaveLength(1);
    // Adding to a damaged file never fails either (bad entries are dropped when next listed).
    await write('history/r2.json', content);
    await storage.addHistory('r2', { ...entry, id: 'new' });
    await expect(storage.listHistory('r2')).resolves.toBeDefined();
    // Writing works again afterwards.
    await storage.addHistory('r1', { ...entry, id: 'new' });
    expect((await storage.listHistory('r1')).map((e) => e.id)).toEqual(['new']);
  });

  it('lists and opens the other entries when one stored body cannot be unsealed', async () => {
    const sealed = new JsonFileStorage(dataDir, new FakeCipher());
    await sealed.addHistory('r1', { ...entry, id: 'good', bodyText: 'fine' });
    const file = join(dataDir, 'history', 'r1.json');
    const doc = JSON.parse(await readFile(file, 'utf8')) as { entries: unknown[] };
    doc.entries.push({ ...entry, id: 'bad', bodyText: { $enc: 'bm9wZQ==' } });
    await writeFile(file, JSON.stringify(doc));
    expect((await sealed.listHistory('r1')).map((e) => e.id)).toEqual(['good', 'bad']);
    expect((await sealed.getHistoryEntry('r1', 'good'))?.bodyText).toBe('fine');
    // The bad entry fails on its own; the file is not moved aside.
    await expect(sealed.getHistoryEntry('r1', 'bad')).rejects.toThrow();
    expect((await sealed.listHistory('r1')).map((e) => e.id)).toEqual(['good', 'bad']);
    expect((await readdir(join(dataDir, 'history'))).filter((f) => f.endsWith('.bad'))).toEqual([]);
    // An entry id is only looked up in its own request's file.
    await sealed.addHistory('r2', { ...entry, id: 'other' });
    expect(await sealed.getHistoryEntry('r1', 'other')).toBeNull();
    expect(await sealed.getHistoryEntry('r2', 'good')).toBeNull();
  });

  it('adds an entry without unsealing the stored ones, keeping the newest 20', async () => {
    const cipher = new FakeCipher();
    const spied = new JsonFileStorage(dataDir, cipher);
    for (let i = 0; i < 25; i++)
      await spied.addHistory('r1', { ...entry, id: `e${String(i)}`, bodyText: `b${String(i)}` });
    const decrypt = vi.spyOn(cipher, 'decrypt');
    const encrypt = vi.spyOn(cipher, 'encrypt');
    await spied.addHistory('r1', { ...entry, id: 'last', bodyText: 'x' });
    expect(decrypt).not.toHaveBeenCalled();
    expect(encrypt).toHaveBeenCalledOnce();
    const list = await spied.listHistory('r1');
    expect(decrypt).not.toHaveBeenCalled(); // Listing reads no bodies either.
    expect(list).toHaveLength(20);
    expect(list.slice(0, 2).map((e) => e.id)).toEqual(['last', 'e24']);
    expect(list[0]).not.toHaveProperty('bodyText');
    expect((await spied.getHistoryEntry('r1', 'e24'))?.bodyText).toBe('b24');
    expect(decrypt).toHaveBeenCalledOnce();
    expect(await spied.getHistoryEntry('r1', 'gone')).toBeNull();
  });

  it('stores bodies as $plain without a keyring', async () => {
    const plain = new JsonFileStorage(dataDir, new FakeCipher(false));
    await plain.addHistory('r1', { ...entry, bodyText: '', bodyBase64: 'AAE=' });
    expect(await readFile(join(dataDir, 'history', 'r1.json'), 'utf8')).toContain('"$plain"');
    expect(await plain.getHistoryEntry('r1', 'h1')).toMatchObject({
      bodyText: '',
      bodyBase64: 'AAE=',
    });
  });

  it('moves the cookie file aside on discard; a missing file is fine', async () => {
    await storage.discardCookies();
    await write('cookies.json', '{ broken');
    await storage.discardCookies();
    expect(await storage.loadCookies()).toEqual([]);
  });

  it('surfaces a discard that cannot move the file (the target is a non-empty folder)', async () => {
    await write('cookies.json/blocker', 'a directory in the way');
    vi.spyOn(Date, 'now').mockReturnValue(0);
    await write('cookies.json.0.bad/x', 'occupied');
    await expect(storage.discardCookies()).rejects.toThrow();
  });
});

describe('JsonFileStorage upgrades phase-1 unsupported bodies on load', () => {
  it('converts formdata, file and graphql originals, clearing file paths', async () => {
    const unsupported = (name: string, original: unknown) =>
      makeRequest({ name, body: { type: 'unsupported', original } });
    const project = makeProject({
      id: 'p1',
      items: [
        unsupported('Form', {
          mode: 'formdata',
          formdata: [
            { key: 'f', type: 'file', src: '/home/me/x' },
            { key: 't', type: 'text', value: 'v' },
          ],
        }),
        makeFolder([unsupported('File', { mode: 'file', file: { src: '/home/me/a.bin' } })]),
        unsupported('Gql', { mode: 'graphql', graphql: { query: '{a}', variables: '' } }),
        unsupported('Odd', { mode: 'weird' }),
      ],
    });
    await storage.saveProject(project);
    const loaded = await storage.getProject('p1');
    const bodies = [
      loaded.items[0],
      (loaded.items[1] as Folder).items[0],
      loaded.items[2],
      loaded.items[3],
    ].map((i) => i?.kind === 'request' && i.body);
    expect(bodies).toEqual([
      {
        type: 'multipart',
        fields: [
          { key: 'f', value: '', kind: 'file', enabled: true },
          { key: 't', value: 'v', kind: 'text', enabled: true },
        ],
      },
      { type: 'binary', filePath: '' },
      { type: 'graphql', query: '{a}', variables: '' },
      { type: 'unsupported', original: { mode: 'weird' } },
    ]);
    expect(await storage.listProjects()).toEqual([loaded]);
  });
});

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
    ['a non-object settings entry', { schemaVersion: 1, settings: 5 }],
  ])('falls back to the default settings for %s', async (_label, content) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await write('settings.json', content);
    expect(await storage.getSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it.each([
    ['an invalid value', { requestTimeoutMs: -5 }],
    ['window bounds that are not numbers', { windowBounds: 'big' }],
    [
      'window bounds off any sane scale',
      { windowBounds: { x: 0.5, y: 0, width: 1e9, height: -1, maximized: 'yes' } },
    ],
    ['an expanded id outside the id alphabet', { expandedIds: ['../x'] }],
    [
      'more expanded ids than the cap',
      { expandedIds: Array.from({ length: 5001 }, (_, i) => `i${String(i)}`) },
    ],
  ])('resets only the bad field for %s, keeping the others', async (_label, bad) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const good = { themeId: 'other', sidebarWidth: 321, pickedFiles: ['/a.bin'] };
    await write('settings.json', { schemaVersion: 1, settings: { ...good, ...bad } });
    expect(await storage.getSettings()).toEqual({ ...DEFAULT_SETTINGS, ...good });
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
