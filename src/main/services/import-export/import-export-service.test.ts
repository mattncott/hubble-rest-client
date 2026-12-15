import { beforeEach, describe, expect, it } from 'vitest';
import {
  makeEnvironment,
  makeFolder,
  makeProject,
  makeRequest,
  variable,
} from '../../../../test/support/builders';
import { RecordingTelemetry } from '../../../../test/support/fakes';
import { InMemoryStorage } from '../../../../test/support/in-memory-storage';
import type { HubbleExport, Project } from '../../../shared/models';
import { buildHubbleExport } from './hubble';
import {
  FILE_PATHS_CLEARED,
  ImportExportService,
  parseImport,
  redactEnvironment,
  redactProject,
  stripFilePaths,
} from './import-export-service';
import { POSTMAN_SCHEMA_V21 } from './postman';

let storage: InMemoryStorage;
let telemetry: RecordingTelemetry;
let service: ImportExportService;

beforeEach(() => {
  storage = new InMemoryStorage();
  telemetry = new RecordingTelemetry();
  service = new ImportExportService(storage, '9.9.9', telemetry);
});

const hubbleText = (projects: Project[], environments = [makeEnvironment()]) =>
  JSON.stringify(buildHubbleExport(projects, environments, '1.0.0'));
const postmanText = JSON.stringify({
  info: { _postman_id: 'pm-1', name: 'PM', schema: POSTMAN_SCHEMA_V21 },
  item: [{ name: 'R', request: { url: 'http://x', auth: { type: 'digest' } } }],
});

describe('parseImport', () => {
  it('detects each supported kind', () => {
    expect(parseImport(hubbleText([makeProject()])).kind).toBe('hubble');
    expect(parseImport(postmanText)).toMatchObject({
      kind: 'postman-collection',
      warnings: { 'Unsupported auth (digest)': ['R'] },
    });
    expect(parseImport(JSON.stringify({ name: 'E', values: [] }))).toMatchObject({
      kind: 'postman-environment',
      projects: [],
      environments: [{ name: 'E' }],
    });
  });

  it.each([
    ['invalid JSON', '{nope', 'The file is not valid JSON.'],
    ['an array', '[]', 'Unrecognised file'],
    ['an unknown object', '{"a":1}', 'Unrecognised file'],
  ])('rejects %s', (_label, text, message) => {
    expect(() => parseImport(text)).toThrow(message);
  });
});

describe('ImportExportService.inspect', () => {
  it('lists the names of existing projects and environments the file would replace', async () => {
    const project = makeProject({ name: 'Existing' });
    const env = makeEnvironment({ name: 'Env' });
    await storage.saveProject(project);
    await storage.saveEnvironment(env);

    expect(await service.inspect(hubbleText([project], [env]))).toEqual({
      kind: 'hubble',
      conflicts: ['Existing', 'Env'],
    });
    expect((await service.inspect(hubbleText([makeProject()]))).conflicts).toEqual([]);
  });
});

describe('ImportExportService.import', () => {
  it('saves everything and returns the summary', async () => {
    const project = makeProject({
      items: [makeFolder([makeRequest(), makeRequest()]), makeRequest()],
    });
    const summary = await service.import(hubbleText([project]), 'replace');
    expect(summary).toEqual({
      kind: 'hubble',
      projects: 1,
      environments: 1,
      requests: 3,
      warnings: {},
    });
    expect(await storage.listProjects()).toHaveLength(1);
    expect(await storage.listEnvironments()).toHaveLength(1);
    expect(telemetry.events).toEqual([{ event: 'import', props: { kind: 'hubble' } }]);
  });

  it('replace overwrites items with the same id', async () => {
    const project = makeProject({ name: 'Old' });
    await storage.saveProject(project);
    await service.import(hubbleText([{ ...project, name: 'New' }], []), 'replace');
    expect((await storage.listProjects()).map((p) => p.name)).toEqual(['New']);
  });

  it('replace deletes the history of requests the new version no longer has', async () => {
    const kept = makeRequest();
    const dropped = makeRequest();
    const project = makeProject({ items: [kept, makeFolder([dropped])] });
    await storage.saveProject(project);
    const entry = {
      id: 'h',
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
    await storage.addHistory(kept.id, entry);
    await storage.addHistory(dropped.id, entry);

    await service.import(hubbleText([{ ...project, items: [kept] }], []), 'replace');
    expect(await storage.listHistory(kept.id)).toHaveLength(1);
    expect(await storage.listHistory(dropped.id)).toEqual([]);
  });

  it('copy keeps the existing items and adds renamed copies with new ids', async () => {
    const project = makeProject({ name: 'API' });
    const env = makeEnvironment({ name: 'Dev' });
    await storage.saveProject(project);
    await storage.saveEnvironment(env);

    await service.import(hubbleText([project], [env]), 'copy');

    const projects = await storage.listProjects();
    expect(projects.map((p) => p.name).sort()).toEqual(['API', 'API (copy)']);
    expect(new Set(projects.map((p) => p.id)).size).toBe(2);
    const envs = await storage.listEnvironments();
    expect(envs.map((e) => e.name)).toEqual(['Dev', 'Dev (copy)']);
    expect(envs[1]?.id).not.toBe(env.id);
  });

  it('copy only renames items that actually collide', async () => {
    await service.import(hubbleText([makeProject({ name: 'Fresh' })], []), 'copy');
    expect((await storage.listProjects()).map((p) => p.name)).toEqual(['Fresh']);
  });

  it('returns Postman warnings in the summary', async () => {
    expect((await service.import(postmanText, 'replace')).warnings).toEqual({
      'Unsupported auth (digest)': ['R'],
    });
  });

  it('saves nothing when the file is invalid', async () => {
    await expect(service.import('{', 'replace')).rejects.toThrow();
    expect(await storage.listProjects()).toEqual([]);
  });
});

describe('secret redaction', () => {
  const secretProject = () =>
    makeProject({
      variables: [variable('s', 'hidden', { secret: true }), variable('p', 'shown')],
      items: [
        makeFolder([makeRequest({ auth: { type: 'bearer', token: 'raw-token' } })]),
        makeRequest({ auth: { type: 'bearer', token: ' {{token}} ' } }),
        makeRequest(),
      ],
    });

  it('blanks secret values and literal bearer tokens but keeps {{var}} references', () => {
    const redacted = redactProject(secretProject());
    expect(redacted.variables).toEqual([
      variable('s', '', { secret: true }),
      variable('p', 'shown'),
    ]);
    const [folder, reference, plain] = redacted.items;
    expect(folder).toMatchObject({ items: [{ auth: { type: 'bearer', token: '' } }] });
    expect(reference).toMatchObject({ auth: { token: ' {{token}} ' } });
    expect(plain).toMatchObject({ auth: { type: 'none' } });
  });

  it('blanks every credential field of every auth type', () => {
    const redacted = redactProject(
      makeProject({
        items: [
          makeRequest({ auth: { type: 'basic', username: 'u', password: 'p' } }),
          makeRequest({ auth: { type: 'apikey', key: 'k', value: 'v', addTo: 'header' } }),
          makeRequest({
            auth: {
              type: 'oauth2',
              grantType: 'client_credentials',
              accessTokenUrl: 'u',
              authUrl: '',
              clientId: 'id',
              clientSecret: 'cs',
              scope: '',
              redirectUri: '',
              clientAuth: 'header',
              accessToken: 'at',
              refreshToken: '{{rt}}',
              expiresAt: null,
              headerPrefix: 'Bearer',
            },
          }),
        ],
      }),
    );
    expect(redacted.items.map((i) => (i.kind === 'request' ? i.auth : null))).toMatchObject([
      { username: 'u', password: '' },
      { key: 'k', value: '' },
      { clientId: 'id', clientSecret: '', accessToken: '', refreshToken: '{{rt}}' },
    ]);
  });

  it('blanks secret environment values', () => {
    const env = makeEnvironment({
      variables: [variable('a', '1', { secret: true }), variable('b', '2')],
    });
    expect(redactEnvironment(env).variables).toEqual([
      variable('a', '', { secret: true }),
      variable('b', '2'),
    ]);
  });
});

describe('file paths', () => {
  const withFiles = () =>
    makeProject({
      items: [
        makeFolder([
          makeRequest({ name: 'Bin', body: { type: 'binary', filePath: 'C:\\Users\\me\\a.bin' } }),
        ]),
        makeRequest({
          name: 'Form',
          body: {
            type: 'multipart',
            fields: [
              { key: 't', value: 'keep', kind: 'text', enabled: true },
              { key: 'f', value: '/home/me/x', kind: 'file', enabled: true },
            ],
          },
        }),
        makeRequest({ name: 'Empty', body: { type: 'binary', filePath: '' } }),
      ],
    });

  it('clears every path on a Hubble import, with a warning', () => {
    const parsed = parseImport(hubbleText([withFiles()]));
    expect(JSON.stringify(parsed.projects)).not.toMatch(/a\.bin|home/);
    expect(JSON.stringify(parsed.projects)).toContain('keep');
    expect(parsed.warnings).toEqual({ [FILE_PATHS_CLEARED]: ['Bin', 'Form'] });
  });

  it('never exports paths, Hubble or Postman, with or without secrets', async () => {
    await storage.saveProject(withFiles());
    for (const includeSecrets of [true, false]) {
      expect((await service.exportHubble(null, includeSecrets)).content).not.toMatch(/a\.bin|home/);
      const postman = await service.exportPostman(includeSecrets);
      expect(postman.map((f) => f.content).join()).not.toMatch(/a\.bin|home/);
    }
  });

  it('converts phase-1 unsupported Postman bodies again, clearing their paths', () => {
    const unsupported = (name: string, original: unknown) =>
      makeRequest({ name, body: { type: 'unsupported', original } });
    const { project, cleared } = stripFilePaths(
      makeProject({
        items: [
          unsupported('Form', {
            mode: 'formdata',
            formdata: [{ key: 'f', type: 'file', src: '/home/me/x' }],
          }),
          unsupported('File', { mode: 'file', file: { src: 'C:\\Users\\me\\a.bin' } }),
          unsupported('Gql', { mode: 'graphql', graphql: { query: '{a}', variables: '' } }),
          unsupported('Odd', { mode: 'weird', weird: [{ src: '/home/me/y' }] }),
        ],
      }),
    );
    expect(project.items.map((i) => i.kind === 'request' && i.body)).toEqual([
      { type: 'multipart', fields: [{ key: 'f', value: '', kind: 'file', enabled: true }] },
      { type: 'binary', filePath: '' },
      { type: 'graphql', query: '{a}', variables: '' },
      { type: 'unsupported', original: { mode: 'weird', weird: [{ src: '' }] } },
    ]);
    expect(cleared).toEqual(['Form', 'File', 'Odd']);
  });

  it('never exports src paths kept in an unsupported body', async () => {
    await storage.saveProject(
      makeProject({
        items: [
          makeRequest({
            body: { type: 'unsupported', original: { mode: 'weird', src: ['/home/me/z'] } },
          }),
        ],
      }),
    );
    for (const includeSecrets of [true, false]) {
      expect((await service.exportHubble(null, includeSecrets)).content).not.toContain('home');
      const postman = await service.exportPostman(includeSecrets);
      expect(postman.map((f) => f.content).join()).not.toContain('home');
    }
  });

  it('stripFilePaths leaves other bodies alone', () => {
    const project = makeProject({ items: [makeRequest()] });
    expect(stripFilePaths(project)).toEqual({ project, cleared: [] });
  });
});

describe('ImportExportService.exportHubble', () => {
  it('exports everything, redacted by default', async () => {
    const project = makeProject({ variables: [variable('s', 'x', { secret: true })] });
    await storage.saveProject(project);
    await storage.saveEnvironment(
      makeEnvironment({ variables: [variable('e', 'y', { secret: true })] }),
    );

    const file = JSON.parse((await service.exportHubble(null, false)).content) as HubbleExport;
    expect(file.appVersion).toBe('9.9.9');
    expect(file.projects[0]?.variables[0]?.value).toBe('');
    expect(file.environments[0]?.variables[0]?.value).toBe('');

    const withSecrets = JSON.parse(
      (await service.exportHubble(null, true)).content,
    ) as HubbleExport;
    expect(withSecrets.projects[0]?.variables[0]?.value).toBe('x');
    expect(withSecrets.environments[0]?.variables[0]?.value).toBe('y');
    expect(telemetry.events.at(-1)).toEqual({ event: 'export', props: { kind: 'hubble' } });
  });

  it('exports one project without environments', async () => {
    const a = makeProject({ name: 'A' });
    await storage.saveProject(a);
    await storage.saveProject(makeProject({ name: 'B' }));
    await storage.saveEnvironment(makeEnvironment());

    const file = JSON.parse((await service.exportHubble(a.id, true)).content) as HubbleExport;
    expect(file.projects).toEqual([a]);
    expect(file.environments).toEqual([]);
  });
});

describe('ImportExportService.exportPostman', () => {
  it('writes one collection per project and one file per environment, with safe unique names', async () => {
    await storage.saveProject(makeProject({ name: 'My: API?', createdAt: '2026-01-01T00:00:00Z' }));
    await storage.saveProject(makeProject({ name: 'my_ api_', createdAt: '2026-01-02T00:00:00Z' }));
    await storage.saveProject(makeProject({ name: '   ', createdAt: '2026-01-03T00:00:00Z' }));
    await storage.saveEnvironment(
      makeEnvironment({ name: 'Dev', variables: [variable('k', 's', { secret: true })] }),
    );

    const files = await service.exportPostman(false);
    expect(files.map((f) => f.fileName)).toEqual([
      'My_ API_.postman_collection.json',
      'my_ api_ (2).postman_collection.json',
      'untitled.postman_collection.json',
      'Dev.postman_environment.json',
    ]);
    const env = JSON.parse(files[3]?.content ?? '') as { values: { value: string }[] };
    expect(env.values[0]?.value).toBe('');
    expect(telemetry.events.at(-1)).toEqual({ event: 'export', props: { kind: 'postman' } });

    const withSecrets = await service.exportPostman(true);
    expect(withSecrets[3]?.content).toContain('"value": "s"');
  });
});
