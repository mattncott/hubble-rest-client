/** One block per row of the Postman mapping table (data-model.md §5), then export. */
import { describe, expect, it } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../../test/support/builders';
import { DEFAULT_REDIRECT_URI, type Folder, type RequestDefinition } from '../../../shared/models';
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

  it.each(['xml', 'html', 'javascript', 'text'])('raw with language %s → raw', (language) => {
    const { request, warnings } = body({
      mode: 'raw',
      raw: '<a/>',
      options: { raw: { language } },
    });
    expect(request.body).toEqual({ type: 'raw', language, text: '<a/>' });
    expect(warnings).toEqual({});
  });

  it('raw with no or an unknown language and no JSON header → raw text', () => {
    expect(
      body({ mode: 'raw', raw: '{}' }, [
        { key: 'Content-Type', value: 'application/json', disabled: true },
      ]).request.body,
    ).toEqual({ type: 'raw', language: 'text', text: '{}' });
    expect(
      body({ mode: 'raw', raw: 'x', options: { raw: { language: 'cobol' } } }).request.body,
    ).toEqual({ type: 'raw', language: 'text', text: 'x' });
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

  it('graphql → graphql', () => {
    expect(
      body({ mode: 'graphql', graphql: { query: '{ a }', variables: '{"x":1}' } }).request.body,
    ).toEqual({ type: 'graphql', query: '{ a }', variables: '{"x":1}' });
    expect(body({ mode: 'graphql' }).request.body).toEqual({
      type: 'graphql',
      query: '',
      variables: '',
    });
  });

  it('formdata → multipart, keeping file sources for the import service to clear', () => {
    const { request } = body({
      mode: 'formdata',
      formdata: [
        { key: 't', value: 'v', type: 'text', description: 'd' },
        { key: 'f', src: ['/home/me/a.png', '/b'], type: 'file', disabled: true },
        { key: 'g', src: '/c', type: 'file' },
        'junk',
      ],
    });
    expect(request.body).toEqual({
      type: 'multipart',
      fields: [
        { key: 't', value: 'v', kind: 'text', enabled: true, description: 'd' },
        { key: 'f', value: '/home/me/a.png', kind: 'file', enabled: false },
        { key: 'g', value: '/c', kind: 'file', enabled: true },
      ],
    });
  });

  it('file → binary', () => {
    expect(body({ mode: 'file', file: { src: '/x.bin' } }).request.body).toEqual({
      type: 'binary',
      filePath: '/x.bin',
    });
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

  it('basic and apikey, in v2.1 and v2.0 forms', () => {
    expect(
      importOne({
        url: 'x',
        auth: {
          type: 'basic',
          basic: [
            { key: 'username', value: 'u' },
            { key: 'password', value: 'p' },
          ],
        },
      }).request.auth,
    ).toEqual({ type: 'basic', username: 'u', password: 'p' });
    expect(
      importOne({ url: 'x', auth: { type: 'basic', basic: { username: 'u0' } } }).request.auth,
    ).toEqual({ type: 'basic', username: 'u0', password: '' });
    expect(
      importOne({
        url: 'x',
        auth: {
          type: 'apikey',
          apikey: [
            { key: 'key', value: 'X-Key' },
            { key: 'value', value: 'k' },
            { key: 'in', value: 'query' },
          ],
        },
      }).request.auth,
    ).toEqual({ type: 'apikey', key: 'X-Key', value: 'k', addTo: 'query' });
    expect(importOne({ url: 'x', auth: { type: 'apikey' } }).request.auth).toMatchObject({
      addTo: 'header',
    });
  });

  it('oauth2 client credentials and authorization code, without tokens', () => {
    const oauth = (entries: Record<string, unknown>) =>
      importOne({
        url: 'x',
        auth: {
          type: 'oauth2',
          oauth2: Object.entries(entries).map(([key, value]) => ({ key, value })),
        },
      }).request.auth;
    expect(
      oauth({
        grant_type: 'client_credentials',
        accessTokenUrl: 'https://id/token',
        clientId: 'c',
        clientSecret: 's',
        scope: 'a b',
        client_authentication: 'body',
        accessToken: 'never-imported',
        headerPrefix: 'Token',
      }),
    ).toEqual({
      type: 'oauth2',
      grantType: 'client_credentials',
      accessTokenUrl: 'https://id/token',
      authUrl: '',
      clientId: 'c',
      clientSecret: 's',
      scope: 'a b',
      redirectUri: 'http://127.0.0.1:53682/callback',
      clientAuth: 'body',
      accessToken: '',
      refreshToken: '',
      expiresAt: null,
      headerPrefix: 'Token',
    });
    expect(
      oauth({ grant_type: 'authorization_code_with_pkce', redirect_uri: 'http://127.0.0.1:1/cb' }),
    ).toMatchObject({
      grantType: 'authorization_code',
      redirectUri: 'http://127.0.0.1:1/cb',
      clientAuth: 'header',
      headerPrefix: 'Bearer',
    });
    expect(oauth({})).toMatchObject({ grantType: 'authorization_code' });
  });

  it('replaces a non-loopback redirect URI and warns about a token not sent in the header', () => {
    const oauth2 = (entries: Record<string, string>) => ({
      type: 'oauth2',
      oauth2: Object.entries(entries).map(([key, value]) => ({ key, value })),
    });
    const { project, warnings } = importCollection(
      collection([
        req(
          { url: 'x', auth: oauth2({ redirect_uri: 'https://evil.test/cb' }) },
          { name: 'Remote' },
        ),
        req({ url: 'y', auth: oauth2({ addTokenTo: 'queryParams' }) }, { name: 'Query' }),
        req(
          {
            url: 'z',
            auth: oauth2({ redirect_uri: 'http://localhost:9/cb', addTokenTo: 'header' }),
          },
          { name: 'Fine' },
        ),
      ]),
    );
    expect(project.items.map((i) => (i.kind === 'request' ? i.auth : null))).toMatchObject([
      { redirectUri: DEFAULT_REDIRECT_URI },
      { redirectUri: DEFAULT_REDIRECT_URI },
      { redirectUri: 'http://localhost:9/cb' },
    ]);
    expect(warnings).toEqual({
      [`OAuth 2.0 redirect URI replaced with ${DEFAULT_REDIRECT_URI}`]: ['Remote'],
      'OAuth 2.0 token is sent in the Authorization header': ['Query'],
    });
  });

  it('other auth types and deprecated grants → none plus a warning naming where they were', () => {
    const { project, warnings } = importCollection(
      collection([
        req({ url: 'x', auth: { type: 'digest', digest: [] } }, { name: 'Digest one' }),
        { name: 'Hawk', auth: { type: 'hawk' }, item: [req({ url: 'y' }, { name: 'In hawk' })] },
        req(
          {
            url: 'z',
            auth: { type: 'oauth2', oauth2: [{ key: 'grant_type', value: 'implicit' }] },
          },
          { name: 'Implicit' },
        ),
      ]),
    );
    expect(project.items[0]).toMatchObject({ auth: { type: 'none' } });
    expect((project.items[1] as Folder).items[0]).toMatchObject({ auth: { type: 'none' } });
    expect(warnings).toEqual({
      'Unsupported auth (digest)': ['Digest one'],
      'Unsupported auth (hawk)': ['Hawk'],
      'Unsupported auth (oauth2 implicit)': ['Implicit'],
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
    expect(bodyOf({ type: 'raw', language: 'xml', text: '<a/>' })).toEqual({
      mode: 'raw',
      raw: '<a/>',
      options: { raw: { language: 'xml' } },
    });
    expect(bodyOf({ type: 'graphql', query: 'q', variables: 'v' })).toEqual({
      mode: 'graphql',
      graphql: { query: 'q', variables: 'v' },
    });
    expect(
      bodyOf({
        type: 'multipart',
        fields: [
          { key: 't', value: 'v', kind: 'text', enabled: true, description: 'd' },
          { key: 'f', value: '', kind: 'file', enabled: false },
        ],
      }),
    ).toEqual({
      mode: 'formdata',
      formdata: [
        { key: 't', type: 'text', value: 'v', description: 'd' },
        { key: 'f', type: 'file', src: '', disabled: true },
      ],
    });
    expect(bodyOf({ type: 'binary', filePath: '' })).toEqual({ mode: 'file', file: { src: '' } });
    const original = { mode: 'weird' };
    expect(bodyOf({ type: 'unsupported', original })).toBe(original);
  });

  it('writes basic, apikey and oauth2 auth, without OAuth tokens', () => {
    const authOf = (auth: RequestDefinition['auth']) =>
      (
        (exportCollection(makeProject({ items: [makeRequest({ auth })] })).item as Json[])[0]
          ?.request as Json
      ).auth as Json;
    const params = (a: Json, type: string) =>
      Object.fromEntries(
        (a[type] as { key: string; value: string }[]).map((e) => [e.key, e.value]),
      );
    expect(params(authOf({ type: 'basic', username: 'u', password: 'p' }), 'basic')).toEqual({
      username: 'u',
      password: 'p',
    });
    expect(
      params(authOf({ type: 'apikey', key: 'k', value: 'v', addTo: 'query' }), 'apikey'),
    ).toEqual({ key: 'k', value: 'v', in: 'query' });
    const oauth = {
      type: 'oauth2',
      grantType: 'authorization_code',
      accessTokenUrl: 'https://id/token',
      authUrl: 'https://id/auth',
      clientId: 'c',
      clientSecret: 's',
      scope: 'a',
      redirectUri: 'http://127.0.0.1:1/cb',
      clientAuth: 'body',
      accessToken: 'AT',
      refreshToken: 'RT',
      expiresAt: 5,
      headerPrefix: 'Bearer',
    } as const;
    const exported = params(authOf(oauth), 'oauth2');
    expect(exported).toMatchObject({
      grant_type: 'authorization_code_with_pkce',
      challengeAlgorithm: 'S256',
      redirect_uri: 'http://127.0.0.1:1/cb',
      client_authentication: 'body',
    });
    expect(JSON.stringify(exported)).not.toMatch(/AT|RT/);
    expect(params(authOf({ ...oauth, grantType: 'client_credentials' }), 'oauth2').grant_type).toBe(
      'client_credentials',
    );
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
            item: [
              req({ method: 'POST', url: 'http://x/?a=1', body: { mode: 'graphql' } }),
              req({
                method: 'POST',
                url: 'http://x/',
                body: { mode: 'raw', raw: '<a/>', options: { raw: { language: 'xml' } } },
                auth: { type: 'basic', basic: { username: 'u', password: 'p' } },
              }),
              req({
                method: 'POST',
                url: 'http://x/',
                body: { mode: 'formdata', formdata: [{ key: 'a', value: '1' }] },
                auth: { type: 'apikey', apikey: { key: 'k', value: 'v' } },
              }),
              req({
                method: 'PUT',
                url: 'http://x/',
                body: { mode: 'file', file: {} },
                auth: { type: 'oauth2', oauth2: { grant_type: 'client_credentials' } },
              }),
            ],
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
