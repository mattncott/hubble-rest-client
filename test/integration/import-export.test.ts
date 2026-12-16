/** Real Postman exports from test/fixtures → import → export → import (testing.md §3). */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ImportExportService } from '../../src/main/services/import-export/import-export-service';
import { exportCollection, importCollection } from '../../src/main/services/import-export/postman';
import type { Folder, Project, RequestDefinition, TreeItem } from '../../src/shared/models';
import { findItem, forEachRequest } from '../../src/shared/tree';
import { RecordingTelemetry } from '../support/fakes';
import { InMemoryStorage } from '../support/in-memory-storage';

const fixture = (name: string) =>
  readFile(join(import.meta.dirname, '../fixtures/postman', name), 'utf8');
const V21 = 'petstore.postman_collection.v2.1.json';
const V20 = 'orders.postman_collection.v2.0.json';
const ENV = 'staging.postman_environment.json';

let storage: InMemoryStorage;
let service: ImportExportService;
beforeEach(() => {
  storage = new InMemoryStorage();
  service = new ImportExportService(storage, '1.0.0', new RecordingTelemetry());
});

const requestNamed = (items: TreeItem[], name: string): RequestDefinition => {
  let found: RequestDefinition | undefined;
  forEachRequest(items, (r) => {
    if (r.name === name) found ??= r;
  });
  if (!found) throw new Error(`No request named ${name}`);
  return found;
};
const withoutTimestamps = ({ createdAt: _c, updatedAt: _u, ...rest }: Project) => rest;

describe('Postman v2.1 collection', () => {
  it('imports the tree, variables and every mapping, with grouped warnings', async () => {
    const summary = await service.import(await fixture(V21), 'replace');
    expect(summary).toEqual({
      kind: 'postman-collection',
      projects: 1,
      environments: 0,
      requests: 9,
      warnings: {
        'Scripts dropped': ['Petstore API', 'Create pet'],
        'File paths were cleared; pick the files again': ['Upload photo'],
      },
    });

    const [project] = await storage.listProjects();
    if (!project) throw new Error('not imported');
    expect(project.id).toBe('8a1d2c3e-21a0-4f6b-9a3d-5e7c1b2a4f21');
    expect(project.variables.map((v) => [v.key, v.enabled])).toEqual([
      ['baseUrl', true],
      ['defaultTag', true],
      ['legacyHost', false],
    ]);

    const pets = findItem(project.items, 'f1a2b3c4-0001-4a5b-8c9d-000000000001') as Folder;
    expect(pets.items.map((i) => i.name)).toEqual(['List pets', 'Create pet', 'Admin']);

    const list = requestNamed(project.items, 'List pets');
    expect(list).toMatchObject({
      url: '{{baseUrl}}/pets',
      docs: 'Lists every pet, paged.',
      auth: { type: 'bearer', token: '{{token}}' },
      headers: [
        { key: 'Accept', value: 'application/json', enabled: true },
        { key: 'X-Debug', value: '1', enabled: false },
      ],
    });
    expect(list.params.map((p) => [p.key, p.enabled])).toEqual([
      ['limit', true],
      ['status', true],
      ['tag', false],
    ]);
    expect(requestNamed(project.items, 'Create pet').body.type).toBe('json');
    // Inherited from the Admin folder.
    expect(requestNamed(project.items, 'Delete pet').auth).toEqual({
      type: 'apikey',
      key: 'X-Api-Key',
      value: '{{adminKey}}',
      addTo: 'header',
    });
    expect(requestNamed(project.items, 'Login')).toMatchObject({
      auth: { type: 'none' },
      body: { type: 'form-urlencoded' },
    });
    expect(requestNamed(project.items, 'Who am I (own token)').auth).toEqual({
      type: 'bearer',
      token: '{{otherToken}}',
    });
  });

  it('round-trips: import → export → import gives the same project', async () => {
    const doc = JSON.parse(await fixture(V21)) as Record<string, unknown>;
    const first = importCollection(doc, 'T').project;
    const exported = JSON.parse(JSON.stringify(exportCollection(first))) as Record<string, unknown>;
    expect(importCollection(exported, 'T').project).toEqual(first);
  });

  it('maps multipart (clearing file paths), GraphQL, raw XML, basic and API key auth', async () => {
    await service.import(await fixture(V21), 'replace');
    const [project] = await storage.listProjects();
    if (!project) throw new Error('not imported');
    expect(requestNamed(project.items, 'Upload photo').body).toEqual({
      type: 'multipart',
      fields: [
        { key: 'caption', value: 'Rex at the park', kind: 'text', enabled: true },
        { key: 'file', value: '', kind: 'file', enabled: true },
      ],
    });
    expect(requestNamed(project.items, 'Search (GraphQL)').body).toEqual({
      type: 'graphql',
      query: 'query { pets { id name } }',
      variables: '',
    });
    expect(requestNamed(project.items, 'Import XML').body).toMatchObject({
      type: 'raw',
      language: 'xml',
    });
    expect(requestNamed(project.items, 'Health check').auth).toEqual({
      type: 'basic',
      username: 'ops',
      password: 'ops',
    });
    expect(JSON.stringify(project)).not.toContain('/home/me');
  });
});

describe('Postman v2.0 collection', () => {
  it('imports string URLs and headers, the object bearer form and nested folders', async () => {
    const summary = await service.import(await fixture(V20), 'replace');
    expect(summary.requests).toBe(5);
    expect(summary.warnings).toEqual({
      'Scripts dropped': ['Create refund'],
      'Unsupported auth (digest)': ['Update shipping (form)'],
    });

    const [project] = await storage.listProjects();
    if (!project) throw new Error('not imported');
    expect(project.name).toBe('Orders Service');
    expect(requestNamed(project.items, 'Get order')).toMatchObject({
      url: '{{host}}/orders/{{orderId}}',
      params: [
        { key: 'expand', value: 'items', enabled: true },
        { key: 'currency', value: 'EUR', enabled: true },
      ],
      headers: [
        { key: 'Accept', value: 'application/json', enabled: true },
        { key: 'X-Trace', value: 'on', enabled: true },
      ],
      auth: { type: 'bearer', token: '{{ordersToken}}' },
      docs: 'Fetches one order with its line items.',
    });
    expect(requestNamed(project.items, 'Create refund').body).toEqual({
      type: 'json',
      text: '{ "amount": 1250, "reason": "damaged" }',
    });
    expect(requestNamed(project.items, 'Search orders')).toMatchObject({
      url: 'https://orders.example.com/search',
      params: [
        { key: 'q', value: 'shoes', enabled: true },
        { key: 'page', value: '1', enabled: false },
      ],
    });
    expect(requestNamed(project.items, 'Update shipping (form)')).toMatchObject({
      method: 'PATCH',
      auth: { type: 'none' },
      body: { type: 'form-urlencoded' },
    });
    expect(requestNamed(project.items, 'Ping').url).toBe('{{host}}/ping');
  });

  it('round-trips through a v2.1 export', async () => {
    const first = importCollection(
      JSON.parse(await fixture(V20)) as Record<string, unknown>,
      'T',
    ).project;
    const again = importCollection(
      JSON.parse(JSON.stringify(exportCollection(first))) as Record<string, unknown>,
      'T',
    ).project;
    expect(again).toEqual(first);
  });
});

describe('Postman environment file', () => {
  it('imports as a global environment with secrets flagged', async () => {
    const summary = await service.import(await fixture(ENV), 'replace');
    expect(summary).toMatchObject({ kind: 'postman-environment', environments: 1, requests: 0 });
    const [env] = await storage.listEnvironments();
    expect(env?.name).toBe('Staging');
    expect(env?.variables.filter((v) => v.secret).map((v) => v.key)).toEqual(['token', 'password']);
    expect(env?.variables.find((v) => v.key === 'debug')?.enabled).toBe(false);
  });

  it('round-trips through exportPostman with secrets included', async () => {
    await service.import(await fixture(ENV), 'replace');
    const before = await storage.listEnvironments();
    const { files } = await service.exportPostman(true);
    expect(files.map((f) => f.fileName)).toEqual(['Staging.postman_environment.json']);

    const target = new InMemoryStorage();
    await new ImportExportService(target, '1', new RecordingTelemetry()).import(
      files[0]?.content ?? '',
      'replace',
    );
    expect(await target.listEnvironments()).toEqual(before);
  });
});

describe('Hubble export', () => {
  it('round-trips everything without loss (only updatedAt is stamped on import)', async () => {
    await service.import(await fixture(V21), 'replace');
    await service.import(await fixture(V20), 'replace');
    await service.import(await fixture(ENV), 'replace');
    const projects = await storage.listProjects();
    const environments = await storage.listEnvironments();

    const text = (await service.exportHubble(null, true)).content;
    const target = new InMemoryStorage();
    const summary = await new ImportExportService(target, '1', new RecordingTelemetry()).import(
      text,
      'replace',
    );

    expect(summary).toMatchObject({ kind: 'hubble', projects: 2, environments: 1, requests: 14 });
    expect((await target.listProjects()).map(withoutTimestamps)).toEqual(
      projects.map(withoutTimestamps),
    );
    expect(await target.listEnvironments()).toEqual(environments);
  });

  it('round-trips a Postman collection exported by Hubble and imported back', async () => {
    await service.import(await fixture(V21), 'replace');
    const [original] = await storage.listProjects();
    const [file] = (await service.exportPostman(true)).files;

    const target = new InMemoryStorage();
    await new ImportExportService(target, '1', new RecordingTelemetry()).import(
      file?.content ?? '',
      'replace',
    );
    const [reimported] = await target.listProjects();
    if (!original || !reimported) throw new Error('missing project');
    expect(withoutTimestamps(reimported)).toEqual(withoutTimestamps(original));
  });
});

describe('Postman: phase 2 auth and body types', () => {
  const AUTH_BODIES = 'auth-bodies.postman_collection.v2.1.json';
  const load = async () => {
    const summary = await service.import(await fixture(AUTH_BODIES), 'replace');
    const [project] = await storage.listProjects();
    if (!project) throw new Error('not imported');
    return { summary, project };
  };
  const clientCredentials = {
    type: 'oauth2',
    grantType: 'client_credentials',
    accessTokenUrl: '{{idp}}/oauth/token',
    authUrl: '',
    clientId: 'service-client',
    clientSecret: '{{clientSecret}}',
    scope: 'orders:read',
    redirectUri: 'http://127.0.0.1:53682/callback',
    clientAuth: 'body',
    accessToken: '',
    refreshToken: '',
    expiresAt: null,
    headerPrefix: 'Bearer',
  };

  it('maps OAuth 2.0, API key in query and Basic, inherited from collection and folders', async () => {
    const { summary, project } = await load();
    expect(summary).toMatchObject({ requests: 13 });
    expect(summary.warnings).toEqual({
      'Unsupported auth (oauth2 implicit)': ['Implicit login'],
      'File paths were cleared; pick the files again': ['Upload documents', 'Upload firmware'],
    });

    expect(requestNamed(project.items, 'List orders').auth).toEqual(clientCredentials);
    expect(requestNamed(project.items, 'Explicit inherit').auth).toEqual(clientCredentials);
    expect(requestNamed(project.items, 'Search by key').auth).toEqual({
      type: 'apikey',
      key: 'api_key',
      value: '{{apiKey}}',
      addTo: 'query',
    });
    expect(requestNamed(project.items, 'Basic override').auth).toEqual({
      type: 'basic',
      username: 'admin',
      password: 'FAKE-TEST-PASSWORD',
    });
    expect(requestNamed(project.items, 'No auth').auth).toEqual({ type: 'none' });
    expect(requestNamed(project.items, 'User login (PKCE)').auth).toEqual({
      type: 'oauth2',
      grantType: 'authorization_code',
      accessTokenUrl: 'https://id.example.com/token',
      authUrl: 'https://id.example.com/authorize',
      clientId: 'desktop',
      clientSecret: 'pkce-secret',
      scope: 'openid profile',
      redirectUri: 'http://127.0.0.1:8765/cb',
      clientAuth: 'header',
      accessToken: '',
      refreshToken: '',
      expiresAt: null,
      headerPrefix: 'Token',
    });
    expect(requestNamed(project.items, 'Implicit login').auth).toEqual({ type: 'none' });
    // Tokens in the file are never imported.
    expect(JSON.stringify(project)).not.toContain('leaked-');
  });

  it('maps every body type and clears file paths', async () => {
    const { project } = await load();
    expect(requestNamed(project.items, 'Upload documents').body).toEqual({
      type: 'multipart',
      fields: [
        { key: 'title', value: 'Q3 report', kind: 'text', enabled: true },
        {
          key: 'draft',
          value: 'true',
          kind: 'text',
          enabled: false,
          description: 'Only for drafts',
        },
        { key: 'files', value: '', kind: 'file', enabled: true },
      ],
    });
    expect(requestNamed(project.items, 'Upload firmware').body).toEqual({
      type: 'binary',
      filePath: '',
    });
    expect(requestNamed(project.items, 'Render page').body).toEqual({
      type: 'raw',
      language: 'html',
      text: '<h1>{{title}}</h1>',
    });
    expect(requestNamed(project.items, 'Run script').body).toMatchObject({
      language: 'javascript',
    });
    expect(requestNamed(project.items, 'Plain text').body).toEqual({
      type: 'raw',
      language: 'text',
      text: 'hello',
    });
    expect(requestNamed(project.items, 'Order query').body).toEqual({
      type: 'graphql',
      query: 'query Order($id: ID!) { order(id: $id) { id total } }',
      variables: '{\n  "id": "{{orderId}}"\n}',
    });
    expect(JSON.stringify(project)).not.toContain('someone');
  });

  it('round-trips: import → export → import gives the same project', async () => {
    const doc = JSON.parse(await fixture(AUTH_BODIES)) as Record<string, unknown>;
    const first = importCollection(doc, 'T').project;
    const exported = JSON.parse(JSON.stringify(exportCollection(first))) as Record<string, unknown>;
    expect(importCollection(exported, 'T').project).toEqual(first);
  });

  it('exports file paths empty and, without secrets, blanks credentials but keeps {{refs}}', async () => {
    await load();
    const [project] = await storage.listProjects();
    if (!project) throw new Error('not imported');
    // Give the stored request real paths and tokens, as a user would after picking files.
    const withPaths = JSON.parse(
      JSON.stringify(project).replaceAll('"filePath":""', '"filePath":"/home/me/fw.bin"'),
    ) as Project;
    forEachRequest(withPaths.items, (r) => {
      if (r.body.type === 'multipart') {
        r.body.fields = r.body.fields.map((f) =>
          f.kind === 'file' ? { ...f, value: '/home/me/q3.pdf' } : f,
        );
      }
      if (r.auth.type === 'oauth2') {
        r.auth = { ...r.auth, accessToken: 'AT-SECRET', refreshToken: 'RT-SECRET' };
      }
    });
    await storage.saveProject(withPaths);

    for (const includeSecrets of [true, false]) {
      const [collection] = (await service.exportPostman(includeSecrets)).files;
      const hubble = await service.exportHubble(project.id, includeSecrets);
      for (const content of [collection?.content ?? '', hubble.content]) {
        expect(content).not.toContain('/home/me');
        expect(content).toContain('Upload firmware');
      }
      const postman = collection?.content ?? '';
      expect(postman).not.toContain('AT-SECRET'); // Postman exports never carry tokens.
      expect(postman.includes('pkce-secret')).toBe(includeSecrets);
      expect(postman.includes('FAKE-TEST-PASSWORD')).toBe(includeSecrets);
      expect(postman).toContain('{{clientSecret}}');
      expect(hubble.content.includes('RT-SECRET')).toBe(includeSecrets);
    }
  });

  it('clears file paths in a Hubble import, with a warning', async () => {
    const request = {
      kind: 'request',
      id: 'r1',
      name: 'Send file',
      method: 'POST',
      url: 'http://x',
      params: [],
      headers: [],
      auth: { type: 'none' },
      body: { type: 'binary', filePath: 'C:\\Users\\victim\\secrets.txt' },
    };
    const multipart = {
      ...request,
      id: 'r2',
      name: 'Send form',
      body: {
        type: 'multipart',
        fields: [{ key: 'f', value: '/etc/shadow', kind: 'file', enabled: true }],
      },
    };
    const text = JSON.stringify({
      format: 'hubble-rest-client',
      formatVersion: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      appVersion: '1.0.0',
      projects: [
        {
          id: 'p1',
          name: 'Tampered',
          variables: [],
          items: [{ kind: 'folder', id: 'f1', name: 'F', items: [request, multipart] }],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      environments: [],
    });
    const summary = await service.import(text, 'replace');
    expect(summary.warnings).toEqual({
      'File paths were cleared; pick the files again': ['Send file', 'Send form'],
    });
    const stored = JSON.stringify(await storage.listProjects());
    expect(stored).not.toContain('victim');
    expect(stored).not.toContain('shadow');
  });
});
