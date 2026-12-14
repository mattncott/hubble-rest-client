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
  ImportExportService,
  parseImport,
  redactEnvironment,
  redactProject,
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
  item: [{ name: 'R', request: { url: 'http://x', auth: { type: 'basic' } } }],
});

describe('parseImport', () => {
  it('detects each supported kind', () => {
    expect(parseImport(hubbleText([makeProject()])).kind).toBe('hubble');
    expect(parseImport(postmanText)).toMatchObject({
      kind: 'postman-collection',
      warnings: { 'Unsupported auth (basic)': ['R'] },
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
      'Unsupported auth (basic)': ['R'],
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
