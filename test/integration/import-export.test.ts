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
        'Unsupported auth (apikey)': ['Admin'],
        'Unsupported body type (formdata)': ['Upload photo'],
        'Unsupported body type (graphql)': ['Search (GraphQL)'],
        'Unsupported body type (raw)': ['Import XML'],
        'Unsupported auth (basic)': ['Health check'],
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
    expect(requestNamed(project.items, 'Delete pet').auth).toEqual({ type: 'none' });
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

  it('writes unsupported bodies back exactly as they came in', async () => {
    const doc = JSON.parse(await fixture(V21)) as {
      item: { name: string; request?: { body?: unknown } }[];
    };
    const exported = exportCollection(importCollection(doc).project) as typeof doc;
    for (const name of ['Upload photo', 'Search (GraphQL)', 'Import XML']) {
      const before = doc.item.find((i) => i.name === name)?.request?.body;
      const after = exported.item.find((i) => i.name === name)?.request?.body;
      expect(after).toEqual(before);
    }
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
    const files = await service.exportPostman(true);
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
    const [file] = await service.exportPostman(true);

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
