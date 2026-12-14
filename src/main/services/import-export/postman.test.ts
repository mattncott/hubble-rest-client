/** One block per row of the Postman mapping table (data-model.md §5), then export. */
import { describe, expect, it } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../../test/support/builders';
import type { Folder, RequestDefinition } from '../../../shared/models';
import {
  exportCollection,
  exportEnvironment,
  importCollection,
  importEnvironment,
  isPostmanCollection,
  isPostmanEnvironment,
  POSTMAN_SCHEMA_V21,
} from './postman';

type Json = Record<string, unknown>;
const NOW = '2026-12-01T00:00:00.000Z';
const V20 = 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json';

const collection = (item: unknown[], extra: Json = {}): Json => ({
  info: { _postman_id: 'col-1', name: 'Col', schema: POSTMAN_SCHEMA_V21 },
  item,
  ...extra,
});
const req = (request: unknown, extra: Json = {}): Json => ({ name: 'R', request, ...extra });
/** Imports a collection and returns its first root item as a request. */
const importOne = (request: unknown, extra: Json = {}) => {
  const { project, warnings } = importCollection(collection([req(request)], extra), NOW);
  return { request: project.items[0] as RequestDefinition, warnings };
};

describe('detection', () => {
  it('recognises v2.0 and v2.1 collections only', () => {
    expect(isPostmanCollection(collection([]))).toBe(true);
    expect(isPostmanCollection({ info: { schema: V20 }, item: [] })).toBe(true);
    expect(
      isPostmanCollection({
        info: { schema: 'https://schema.getpostman.com/json/collection/v1.0.0/' },
        item: [],
      }),
    ).toBe(false);
    expect(isPostmanCollection({ info: { schema: POSTMAN_SCHEMA_V21 } })).toBe(false);
  });

  it('recognises environment files', () => {
    expect(isPostmanEnvironment({ name: 'E', values: [] })).toBe(true);
    expect(isPostmanEnvironment({ name: 'E', values: [], item: [] })).toBe(false);
    expect(isPostmanEnvironment({ values: [] })).toBe(false);
  });
});

describe('import: Collection → Project', () => {
  it('keeps a safe _postman_id and the name, and stamps the import time', () => {
    const { project } = importCollection(collection([]), NOW);
    expect(project).toEqual({
      id: 'col-1',
      name: 'Col',
      variables: [],
      items: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  it('assigns a fresh id when the source id is unsafe, and a default name', () => {
    const { project } = importCollection({ info: { _postman_id: '../x', schema: V20 }, item: [] });
    expect(project.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(project.name).toBe('Imported collection');
  });
});

describe('import: item with item[] → Folder (recursive)', () => {
  it('builds nested folders and skips entries that are neither folder nor request', () => {
    const { project } = importCollection(
      collection([
        { name: 'Outer', id: 'f1', item: [{ name: 'Inner', item: [req('http://x')] }] },
        { name: 'Neither' },
        'not an object',
      ]),
    );
    expect(project.items).toHaveLength(1);
    const outer = project.items[0] as Folder;
    expect(outer).toMatchObject({ kind: 'folder', id: 'f1', name: 'Outer' });
    const inner = outer.items[0] as Folder;
    expect(inner.kind).toBe('folder');
    expect(inner.items[0]).toMatchObject({ kind: 'request', url: 'http://x' });
  });

  it('names untitled items', () => {
    const { project } = importCollection(collection([{ item: [] }]));
    expect(project.items[0]?.name).toBe('Untitled');
  });
});

describe('import: item with request → RequestDefinition', () => {
  it('maps method (upper-cased, default GET), name and id', () => {
    const { request } = importOne({ method: 'patch', url: 'http://x' }, {});
    expect(request).toMatchObject({ kind: 'request', name: 'R', method: 'PATCH' });
    expect(importOne({ url: 'http://x' }).request.method).toBe('GET');
  });

  it('accepts a bare URL string as the request (v2.0)', () => {
    expect(importOne('{{host}}/ping?a=1').request).toMatchObject({
      method: 'GET',
      url: '{{host}}/ping',
      params: [{ key: 'a', value: '1', enabled: true }],
    });
  });
});

describe('import: url.raw / object → url + params', () => {
  it('takes the URL from raw and params from url.query, including disabled ones', () => {
    const { request } = importOne({
      url: {
        raw: '{{base}}/pets?limit=10',
        query: [
          { key: 'limit', value: '10', description: 'Page size' },
          { key: 'tag', value: 'dog', disabled: true },
        ],
      },
    });
    expect(request.url).toBe('{{base}}/pets');
    expect(request.params).toEqual([
      { key: 'limit', value: '10', enabled: true, description: 'Page size' },
      { key: 'tag', value: 'dog', enabled: false },
    ]);
  });

  it('parses params from raw when there is no query array', () => {
    expect(importOne({ url: { raw: 'http://x/?a=1' } }).request.params).toEqual([
      { key: 'a', value: '1', enabled: true },
    ]);
  });

  it('builds the URL from protocol/host/path when raw is missing', () => {
    const { request } = importOne({
      url: { protocol: 'https', host: ['api', 'example', 'com'], path: ['v1', 'users'] },
    });
    expect(request.url).toBe('https://api.example.com/v1/users');
    expect(importOne({ url: { host: 'h.test', path: 'p' } }).request.url).toBe('h.test/p');
    expect(importOne({ url: { host: 'h.test' } }).request.url).toBe('h.test');
  });

  it('uses an empty URL when there is none', () => {
    expect(importOne({ method: 'GET' }).request).toMatchObject({ url: '', params: [] });
  });
});

describe('import: header[] (disabled) → headers (enabled = !disabled)', () => {
  it('maps the disabled flag', () => {
    const { request } = importOne({
      url: 'x',
      header: [
        { key: 'Accept', value: 'application/json' },
        { key: 'X-Debug', value: '1', disabled: true },
        'junk',
      ],
    });
    expect(request.headers).toEqual([
      { key: 'Accept', value: 'application/json', enabled: true },
      { key: 'X-Debug', value: '1', enabled: false },
    ]);
  });

  it('parses the v2.0 "Key: value" header string', () => {
    const { request } = importOne({ url: 'x', header: 'Accept: a/b\nX-Url: http://y\n\nnoise' });
    expect(request.headers).toEqual([
      { key: 'Accept', value: 'a/b', enabled: true },
      { key: 'X-Url', value: 'http://y', enabled: true },
    ]);
  });
});

describe('import: bodies', () => {
  const body = (b: unknown, header: unknown[] = []) => importOne({ url: 'x', header, body: b });

  it('raw with language json → json', () => {
    const { request } = body({
      mode: 'raw',
      raw: '{"a":1}',
      options: { raw: { language: 'json' } },
    });
    expect(request.body).toEqual({ type: 'json', text: '{"a":1}' });
  });

  it('raw without a language but with a JSON Content-Type → json', () => {
    const { request } = body({ mode: 'raw', raw: '{}' }, [
      { key: 'content-type', value: 'application/json' },
    ]);
    expect(request.body).toEqual({ type: 'json', text: '{}' });
  });

  it('raw with another language → unsupported, original kept, with a warning', () => {
    const original = { mode: 'raw', raw: '<a/>', options: { raw: { language: 'xml' } } };
    const { request, warnings } = body(original);
    expect(request.body).toEqual({ type: 'unsupported', original });
    expect(warnings).toEqual({ 'Unsupported body type (raw)': ['R'] });
  });

  it('raw with no language and a disabled JSON header → unsupported', () => {
    const { request } = body({ mode: 'raw', raw: '{}' }, [
      { key: 'Content-Type', value: 'application/json', disabled: true },
    ]);
    expect(request.body.type).toBe('unsupported');
  });

  it('urlencoded → form-urlencoded', () => {
    const { request } = body({
      mode: 'urlencoded',
      urlencoded: [
        { key: 'a', value: '1' },
        { key: 'b', value: '2', disabled: true },
      ],
    });
    expect(request.body).toEqual({
      type: 'form-urlencoded',
      fields: [
        { key: 'a', value: '1', enabled: true },
        { key: 'b', value: '2', enabled: false },
      ],
    });
  });

  it.each(['formdata', 'file', 'graphql'])('%s → unsupported with a warning', (mode) => {
    const original = { mode, [mode]: {} };
    const { request, warnings } = body(original);
    expect(request.body).toEqual({ type: 'unsupported', original });
    expect(warnings).toEqual({ [`Unsupported body type (${mode})`]: ['R'] });
  });

  it('an unknown mode is named in the warning', () => {
    expect(body({ mode: 7 }).warnings).toEqual({ 'Unsupported body type (7)': ['R'] });
    expect(body({ mode: null }).warnings).toEqual({ 'Unsupported body type (unknown)': ['R'] });
  });

  it('a missing, mode-less or disabled body → none', () => {
    expect(body(undefined).request.body).toEqual({ type: 'none' });
    expect(body({}).request.body).toEqual({ type: 'none' });
    expect(body({ mode: 'raw', raw: 'x', disabled: true }).request.body).toEqual({ type: 'none' });
  });
});

describe('import: auth', () => {
  const bearer21 = (token: string) => ({
    type: 'bearer',
    bearer: [{ key: 'token', value: token }],
  });

  it('bearer on the request (v2.1 array form)', () => {
    expect(importOne({ url: 'x', auth: bearer21('t') }).request.auth).toEqual({
      type: 'bearer',
      token: 't',
    });
  });

  it('bearer in the v2.0 object form', () => {
    expect(
      importOne({ url: 'x', auth: { type: 'bearer', bearer: { token: 't0' } } }).request.auth,
    ).toEqual({ type: 'bearer', token: 't0' });
  });

  it('bearer without a token entry gives an empty token', () => {
    expect(importOne({ url: 'x', auth: { type: 'bearer', bearer: [] } }).request.auth).toEqual({
      type: 'bearer',
      token: '',
    });
  });

  it('copies bearer inherited from the collection and from folders onto each request', () => {
    const { project } = importCollection(
      collection(
        [
          req({ url: 'a' }, { name: 'root' }),
          { name: 'F', auth: bearer21('folder'), item: [req({ url: 'b' }, { name: 'inF' })] },
          { name: 'G', auth: { type: 'inherit' }, item: [req({ url: 'c' }, { name: 'inG' })] },
        ],
        { auth: bearer21('collection') },
      ),
    );
    const [root, f, g] = project.items as [RequestDefinition, Folder, Folder];
    expect(root.auth).toEqual({ type: 'bearer', token: 'collection' });
    expect(f.items[0]).toMatchObject({ auth: { type: 'bearer', token: 'folder' } });
    expect(g.items[0]).toMatchObject({ auth: { type: 'bearer', token: 'collection' } });
  });

  it('noauth → none, and it clears inherited auth', () => {
    const { project } = importCollection(
      collection([{ name: 'F', auth: { type: 'noauth' }, item: [req({ url: 'x' })] }], {
        auth: bearer21('c'),
      }),
    );
    expect((project.items[0] as Folder).items[0]).toMatchObject({ auth: { type: 'none' } });
  });

  it('other auth types → none plus a warning naming where they were', () => {
    const { project, warnings } = importCollection(
      collection([
        req({ url: 'x', auth: { type: 'basic', basic: [] } }, { name: 'Basic one' }),
        { name: 'Keys', auth: { type: 'apikey' }, item: [req({ url: 'y' }, { name: 'In keys' })] },
      ]),
    );
    expect(project.items[0]).toMatchObject({ auth: { type: 'none' } });
    expect((project.items[1] as Folder).items[0]).toMatchObject({ auth: { type: 'none' } });
    expect(warnings).toEqual({
      'Unsupported auth (basic)': ['Basic one'],
      'Unsupported auth (apikey)': ['Keys'],
    });
  });
});

describe('import: collection.variable[] → project variables', () => {
  it('maps secret and disabled flags', () => {
    const { project } = importCollection(
      collection([], {
        variable: [
          { key: 'base', value: 'http://x', type: 'string' },
          { key: 'key', value: 's', type: 'secret' },
          { key: 'off', value: '1', disabled: true },
          { key: 'num', value: 5 },
          null,
        ],
      }),
    );
    expect(project.variables).toEqual([
      variable('base', 'http://x'),
      variable('key', 's', { secret: true }),
      variable('off', '1', { enabled: false }),
      variable('num', '5'),
    ]);
  });
});

describe('import: event[] (scripts) → dropped + warning', () => {
  it('warns for collection, folder and request scripts', () => {
    const script = [{ listen: 'test', script: { exec: ['x'] } }];
    const { warnings } = importCollection(
      collection(
        [{ name: 'F', event: script, item: [req({ url: 'x' }, { name: 'Q', event: script })] }],
        {
          event: script,
        },
      ),
    );
    expect(warnings).toEqual({ 'Scripts dropped': ['Col', 'F', 'Q'] });
  });

  it('ignores an empty event list', () => {
    expect(importOne({ url: 'x' }, { event: [] }).warnings).toEqual({});
  });
});

describe('import: description → docs', () => {
  it('reads string and {content} descriptions, preferring the request one', () => {
    expect(importOne({ url: 'x', description: 'on request' }).request.docs).toBe('on request');
    expect(
      importCollection(collection([req({ url: 'x' }, { description: { content: 'on item' } })]))
        .project.items[0],
    ).toMatchObject({ docs: 'on item' });
    expect('docs' in importOne({ url: 'x', description: '' }).request).toBe(false);
  });
});

describe('import: Postman environment → Environment', () => {
  it('maps values with type secret → secret: true', () => {
    expect(
      importEnvironment({
        id: 'env-1',
        name: 'Staging',
        values: [
          { key: 'a', value: '1', type: 'default', enabled: true },
          { key: 'b', value: '2', type: 'secret', enabled: true },
          { key: 'c', value: '3', enabled: false },
        ],
      }),
    ).toEqual({
      id: 'env-1',
      name: 'Staging',
      variables: [
        variable('a', '1'),
        variable('b', '2', { secret: true }),
        variable('c', '3', { enabled: false }),
      ],
    });
  });

  it('defaults the name and assigns an id when missing', () => {
    const env = importEnvironment({ values: [] });
    expect(env.name).toBe('Imported environment');
    expect(env.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('export', () => {
  it('writes a v2.1 collection with folders, requests and variables', () => {
    const request = makeRequest({
      id: 'r1',
      name: 'Get',
      url: 'https://api.example.com/v1/users',
      params: [
        { key: 'a', value: '1', enabled: true, description: 'first' },
        { key: 'b', value: '2', enabled: false },
      ],
      headers: [{ key: 'X', value: 'y', enabled: false }],
      auth: { type: 'bearer', token: '{{t}}', prefix: 'Bearer' },
      docs: 'Docs',
    });
    const project = makeProject({
      id: 'p1',
      name: 'API',
      variables: [variable('k', 'v', { secret: true }), variable('off', 'x', { enabled: false })],
      items: [{ kind: 'folder', id: 'f1', name: 'F', items: [request] }],
    });
    expect(exportCollection(project)).toEqual({
      info: { _postman_id: 'p1', name: 'API', schema: POSTMAN_SCHEMA_V21 },
      item: [
        {
          id: 'f1',
          name: 'F',
          item: [
            {
              id: 'r1',
              name: 'Get',
              request: {
                method: 'GET',
                header: [{ key: 'X', value: 'y', disabled: true }],
                url: {
                  raw: 'https://api.example.com/v1/users?a=1',
                  protocol: 'https',
                  host: ['api', 'example', 'com'],
                  path: ['v1', 'users'],
                  query: [
                    { key: 'a', value: '1', description: 'first' },
                    { key: 'b', value: '2', disabled: true },
                  ],
                },
                auth: {
                  type: 'bearer',
                  bearer: [{ key: 'token', value: '{{t}}', type: 'string' }],
                },
                description: 'Docs',
              },
            },
          ],
        },
      ],
      variable: [
        { key: 'k', value: 'v', type: 'secret' },
        { key: 'off', value: 'x', type: 'default', disabled: true },
      ],
    });
  });

  it('writes bodies by type and unsupported bodies back unchanged', () => {
    const bodyOf = (b: RequestDefinition['body']) =>
      (
        (exportCollection(makeProject({ items: [makeRequest({ body: b })] })).item as Json[])[0]
          ?.request as Json
      ).body;
    expect(bodyOf({ type: 'none' })).toBeUndefined();
    expect(bodyOf({ type: 'json', text: '{}' })).toEqual({
      mode: 'raw',
      raw: '{}',
      options: { raw: { language: 'json' } },
    });
    expect(
      bodyOf({ type: 'form-urlencoded', fields: [{ key: 'a', value: '1', enabled: true }] }),
    ).toEqual({ mode: 'urlencoded', urlencoded: [{ key: 'a', value: '1' }] });
    const original = { mode: 'formdata', formdata: [{ key: 'f', type: 'file' }] };
    expect(bodyOf({ type: 'unsupported', original })).toBe(original);
  });

  it('splits URLs without a scheme or path', () => {
    const urlOf = (url: string) =>
      (
        (
          exportCollection(makeProject({ items: [makeRequest({ url, auth: { type: 'none' } })] }))
            .item as Json[]
        )[0]?.request as Json
      ).url;
    expect(urlOf('{{base}}/a/b')).toEqual({
      raw: '{{base}}/a/b',
      host: ['{{base}}'],
      path: ['a', 'b'],
    });
    expect(urlOf('localhost')).toEqual({ raw: 'localhost', host: ['localhost'], path: [] });
    expect(urlOf('')).toEqual({ raw: '', host: [], path: [] });
  });

  it('writes noauth for requests without auth', () => {
    const item = (exportCollection(makeProject({ items: [makeRequest()] })).item as Json[])[0];
    expect((item?.request as Json).auth).toEqual({ type: 'noauth' });
  });

  it('writes an environment file', () => {
    expect(
      exportEnvironment(
        makeEnvironment({
          id: 'e1',
          name: 'Dev',
          variables: [variable('a', '1', { secret: true }), variable('b', '2', { enabled: false })],
        }),
      ),
    ).toEqual({
      id: 'e1',
      name: 'Dev',
      values: [
        { key: 'a', value: '1', type: 'secret', enabled: true },
        { key: 'b', value: '2', type: 'default', enabled: false },
      ],
      _postman_variable_scope: 'environment',
    });
  });

  it('import → export → import gives the same project', () => {
    const { project } = importCollection(
      collection(
        [
          {
            name: 'F',
            item: [req({ method: 'POST', url: 'http://x/?a=1', body: { mode: 'graphql' } })],
          },
        ],
        {
          variable: [{ key: 'k', value: 'v', type: 'secret' }],
          auth: { type: 'bearer', bearer: { token: 't' } },
        },
      ),
      NOW,
    );
    const again = importCollection(exportCollection(project), NOW).project;
    expect(again).toEqual(project);
  });
});
