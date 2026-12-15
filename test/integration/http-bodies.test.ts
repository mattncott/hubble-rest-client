/**
 * Phase 2 bodies and auth on the wire: the real engine and transport against the local test
 * server. Files are read only when main recorded them as dialog-picked (Settings.pickedFiles).
 */
import { appendFile, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpEngine, prepareRequest, toTransportInit } from '../../src/main/services/http-engine';
import { VariableResolver } from '../../src/main/services/variable-resolver';
import type { RequestDefinition } from '../../src/shared/models';
import { makeEnvironment, makeRequest, variable } from '../support/builders';
import { emptyJar, RecordingTelemetry, unusedOAuth } from '../support/fakes';
import { nodeHttpFetch } from '../../src/main/services/http-transport';
import { InMemoryStorage } from '../support/in-memory-storage';
import { startTestServer, type EchoBody, type TestServer } from '../support/test-server';

let server: TestServer;
let dir: string;
let photo: string;
let blob: string;
const BYTES = Buffer.from(Array.from({ length: 256 }, (_, i) => i));

let storage: InMemoryStorage;
let engine: HttpEngine;
let sendCount = 0;

beforeAll(async () => {
  server = await startTestServer();
  dir = await mkdtemp(join(tmpdir(), 'hubble-bodies-'));
  photo = join(dir, 'photo.png');
  blob = join(dir, 'blob.bin');
  await writeFile(photo, BYTES);
  await writeFile(blob, BYTES);
});
afterAll(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  storage = new InMemoryStorage();
  const env = makeEnvironment({
    variables: [variable('base', server.url), variable('user', 'ada'), variable('file', photo)],
  });
  await storage.environments.saveEnvironment(env);
  await storage.settings.updateSettings({ activeEnvironmentId: env.id });
  await storage.settings.updateSettings({ pickedFiles: [photo, blob] });
  engine = new HttpEngine(
    new VariableResolver(),
    storage,
    new RecordingTelemetry(),
    nodeHttpFetch,
    emptyJar,
    unusedOAuth,
  );
});

const send = (patch: Partial<RequestDefinition>) =>
  engine.send({
    sendId: `send-${String(++sendCount)}`,
    projectId: 'none',
    request: makeRequest({ method: 'POST', url: '{{base}}/echo', ...patch }),
  });
const echoOf = async (patch: Partial<RequestDefinition>): Promise<EchoBody> => {
  const result = await send(patch);
  expect(result.error).toBeUndefined();
  return JSON.parse(result.bodyText) as EchoBody;
};

describe('bodies on the wire', () => {
  it.each([
    ['text', 'text/plain'],
    ['xml', 'application/xml'],
    ['html', 'text/html'],
    ['javascript', 'application/javascript'],
  ] as const)('sends a raw %s body with its content type', async (language, type) => {
    const echo = await echoOf({ body: { type: 'raw', language, text: 'hi {{user}} <b>' } });
    expect(echo.body).toBe('hi ada <b>');
    expect(echo.headers['content-type']).toBe(type);
  });

  it('keeps a user Content-Type over the raw default', async () => {
    const echo = await echoOf({
      headers: [{ key: 'Content-Type', value: 'text/csv', enabled: true }],
      body: { type: 'raw', language: 'text', text: 'a,b' },
    });
    expect(echo.headers['content-type']).toBe('text/csv');
  });

  it('sends GraphQL as JSON with parsed variables', async () => {
    const echo = await echoOf({
      body: { type: 'graphql', query: 'query { me(name: "{{user}}") }', variables: '{"n": 1}' },
    });
    expect(echo.headers['content-type']).toBe('application/json');
    expect(JSON.parse(echo.body)).toEqual({
      query: 'query { me(name: "ada") }',
      variables: { n: 1 },
    });
  });

  it('refuses GraphQL variables that are not JSON, without sending', async () => {
    const result = await send({ body: { type: 'graphql', query: 'q', variables: '{nope' } });
    expect(result.status).toBe(0);
    expect(result.error).toContain('GraphQL variables are not valid JSON');
  });

  it('sends multipart with a boundary, text fields and the picked file bytes', async () => {
    const echo = await echoOf({
      headers: [
        { key: 'Content-Type', value: 'multipart/form-data; boundary=wrong', enabled: true },
      ],
      body: {
        type: 'multipart',
        fields: [
          { key: 'caption', value: 'by {{user}}', kind: 'text', enabled: true },
          { key: 'skipped', value: 'no', kind: 'text', enabled: false },
          { key: 'photo', value: photo, kind: 'file', enabled: true },
        ],
      },
    });
    const type = String(echo.headers['content-type']);
    const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(type)?.[1];
    expect(boundary).toBeDefined();
    expect(boundary).not.toBe('wrong');

    const raw = Buffer.from(echo.bodyBase64, 'base64');
    // Parse with the platform's own multipart parser.
    const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
    expect(form.get('caption')).toBe('by ada');
    expect(form.has('skipped')).toBe(false);
    const file = form.get('photo') as File;
    expect(file.name).toBe('photo.png');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(BYTES);
    expect(echo.headers['content-length']).toBe(String(raw.byteLength));
  });

  it('frames multipart byte for byte as fetch would, with a Content-Length that matches', async () => {
    const empty = join(dir, 'empty.bin');
    const unicode = join(dir, 'résumé 名前.txt');
    await writeFile(empty, '');
    await writeFile(unicode, 'ünïcödé 😀');
    await storage.settings.updateSettings({ pickedFiles: [photo, blob, empty, unicode] });
    const fields: [string, string, 'text' | 'file'][] = [
      ['naïve 名前', 'ünï 😀\r\nline\nlf\rcr', 'text'],
      ['quote"cr\rlf\n', '', 'text'],
      ['photo', photo, 'file'],
      ['photo', blob, 'file'], // The same name twice.
      ['empty', empty, 'file'],
      ['ünï', unicode, 'file'],
      ['last', 'x', 'text'],
    ];
    const echo = await echoOf({
      body: {
        type: 'multipart',
        fields: fields.map(([key, value, kind]) => ({ key, value, kind, enabled: true })),
      },
    });
    const type = String(echo.headers['content-type']);
    const boundary = /boundary=(.+)$/.exec(type)?.[1] ?? 'missing';
    const raw = Buffer.from(echo.bodyBase64, 'base64');
    expect(echo.headers['content-length']).toBe(String(raw.byteLength));

    // The same form encoded by the platform's FormData, with its boundary swapped for ours.
    const form = new FormData();
    for (const [key, value, kind] of fields) {
      if (kind === 'text') form.append(key, value);
      else form.append(key, new Blob([await readFile(value)]), basename(value));
    }
    const reference = new Response(form);
    const theirs = /boundary=(.+)$/.exec(reference.headers.get('content-type') ?? '')?.[1] ?? '';
    const expected = Buffer.from(await reference.arrayBuffer())
      .toString('latin1')
      .replaceAll(theirs, boundary);
    expect(raw.toString('latin1')).toBe(expected);

    // And a parser reads it back.
    const parsed = await new Response(raw, { headers: { 'content-type': type } }).formData();
    expect(parsed.get('naïve 名前')).toBe('ünï 😀\r\nline\r\nlf\r\ncr');
    const photos = parsed.getAll('photo') as File[];
    expect(photos.map((f) => f.name)).toEqual(['photo.png', 'blob.bin']);
    expect((parsed.get('empty') as File).size).toBe(0);
    const named = parsed.get('ünï') as File;
    expect(named.name).toBe('résumé 名前.txt');
    expect(await named.text()).toBe('ünïcödé 😀');
    expect(parsed.get('last')).toBe('x');
  });

  it.each([307, 308])('re-sends a whole multipart body on a %i redirect', async (status) => {
    const echo = await echoOf({
      url: `{{base}}/redirect/${String(status)}?to=/echo`,
      body: {
        type: 'multipart',
        fields: [
          { key: 'a', value: 'b', kind: 'text', enabled: true },
          { key: 'f', value: blob, kind: 'file', enabled: true },
        ],
      },
    });
    const raw = Buffer.from(echo.bodyBase64, 'base64');
    expect(echo.headers['content-length']).toBe(String(raw.byteLength));
    const type = String(echo.headers['content-type']);
    const parsed = await new Response(raw, { headers: { 'content-type': type } }).formData();
    expect(Buffer.from(await (parsed.get('f') as File).arrayBuffer())).toEqual(BYTES);
  });

  it.each([302, 303])('drops a file body on a %i after a POST', async (status) => {
    const echo = await echoOf({
      url: `{{base}}/redirect/${String(status)}?to=/echo`,
      body: { type: 'binary', filePath: blob },
    });
    expect(echo).toMatchObject({ method: 'GET', body: '' });
    expect(echo.headers['content-type']).toBeUndefined();
  });

  describe('a file that changes after the request was prepared', () => {
    let path: string;
    beforeEach(async () => {
      path = join(dir, 'changing.bin');
      await writeFile(path, 'ORIGINAL');
    });
    const bodies = (file: string): [string, RequestDefinition['body']][] => [
      ['binary', { type: 'binary', filePath: file }],
      [
        'multipart',
        {
          type: 'multipart',
          fields: [{ key: 'f', value: file, kind: 'file', enabled: true }],
        },
      ],
    ];
    const sendPrepared = async (body: RequestDefinition['body'], change: () => Promise<void>) => {
      const { url, init } = await toTransportInit(
        prepareRequest(makeRequest({ method: 'POST', url: `${server.url}/echo`, body })),
        [path],
      );
      await change();
      return nodeHttpFetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    };

    it('fails readably when it was deleted, for binary and multipart', async () => {
      for (const [, body] of bodies(path)) {
        await writeFile(path, 'ORIGINAL');
        await expect(sendPrepared(body, () => rm(path))).rejects.toThrow(/ENOENT/);
      }
    });

    it.each([
      ['shrank', () => truncate(path, 3)],
      ['grew', () => appendFile(path, 'MORE')],
    ])('fails fast when it %s, for binary and multipart', async (_label, change) => {
      for (const [, body] of bodies(path)) {
        await writeFile(path, 'ORIGINAL');
        await expect(sendPrepared(body, change)).rejects.toThrow(
          'The file changed size while it was being sent',
        );
      }
    });
  });

  it('sends a binary body byte for byte as application/octet-stream', async () => {
    const echo = await echoOf({ body: { type: 'binary', filePath: blob } });
    expect(Buffer.from(echo.bodyBase64, 'base64')).toEqual(BYTES);
    expect(echo.headers['content-type']).toBe('application/octet-stream');
  });

  it.each([307, 308])('re-sends a binary file on a %i redirect', async (status) => {
    const echo = await echoOf({
      url: `{{base}}/redirect/${String(status)}?to=/echo`,
      body: { type: 'binary', filePath: blob },
    });
    expect(echo.method).toBe('POST');
    expect(Buffer.from(echo.bodyBase64, 'base64')).toEqual(BYTES);
    expect(echo.headers['content-length']).toBe(String(BYTES.byteLength));
  });

  it('never substitutes variables into file paths', async () => {
    const result = await send({ body: { type: 'binary', filePath: '{{file}}' } });
    expect(result.error).toBe('File not allowed: {{file}}. Choose it again with "Choose file".');
    const multipart = await send({
      body: {
        type: 'multipart',
        fields: [{ key: 'f', value: '{{file}}', kind: 'file', enabled: true }],
      },
    });
    expect(multipart.error).toContain('File not allowed: {{file}}');
  });

  describe('files that were not picked in the dialog are refused before any request', () => {
    it.each(['binary', 'multipart'] as const)('%s', async (kind) => {
      const outside = join(dir, 'not-picked.txt');
      await writeFile(outside, 'secret');
      const body: RequestDefinition['body'] =
        kind === 'binary'
          ? { type: 'binary', filePath: outside }
          : {
              type: 'multipart',
              fields: [{ key: 'f', value: outside, kind: 'file', enabled: true }],
            };
      const result = await send({ url: `{{base}}/echo?id=refused-${kind}`, body });
      expect(result.status).toBe(0);
      expect(result.error).toContain(`File not allowed: ${outside}`);
      expect(server.socketClosed(`refused-${kind}`)).toBeUndefined(); // Never connected.
    });
  });

  it('reports a picked file that has since been deleted', async () => {
    const gone = join(dir, 'gone.bin');
    await storage.settings.updateSettings({ pickedFiles: [gone] });
    const result = await send({ body: { type: 'binary', filePath: gone } });
    expect(result.error).toContain(`Cannot read file ${gone}`);
  });

  it('asks for a file when a binary body or file field has none', async () => {
    expect((await send({ body: { type: 'binary', filePath: '' } })).error).toBe(
      'Pick a file for the binary body',
    );
    const result = await send({
      body: { type: 'multipart', fields: [{ key: 'doc', value: '', kind: 'file', enabled: true }] },
    });
    expect(result.error).toBe('Pick a file for field "doc"');
  });
});

describe('auth on the wire', () => {
  it('sends Basic auth, UTF-8 encoded', async () => {
    const echo = await echoOf({
      auth: { type: 'basic', username: '{{user}}', password: 'pä:ss' },
    });
    expect(echo.headers.authorization).toBe(
      `Basic ${Buffer.from('ada:pä:ss', 'utf8').toString('base64')}`,
    );
  });

  it('sends an API key as a header', async () => {
    const echo = await echoOf({
      auth: { type: 'apikey', key: 'X-Api-Key', value: 'k-{{user}}', addTo: 'header' },
    });
    expect(echo.headers['x-api-key']).toBe('k-ada');
  });

  it('appends an API key to the query, encoded, keeping existing params as typed', async () => {
    const echo = await echoOf({
      method: 'GET',
      params: [{ key: 'q', value: 'a b', enabled: true }],
      auth: { type: 'apikey', key: 'api key', value: 'v&=1', addTo: 'query' },
    });
    expect(echo.url).toBe('/echo?q=a%20b&api%20key=v%26%3D1');
    expect(echo.headers['api key']).toBeUndefined();
  });

  it('sends an OAuth 2.0 access token with its prefix', async () => {
    const echo = await echoOf({
      auth: {
        type: 'oauth2',
        grantType: 'client_credentials',
        accessTokenUrl: '',
        authUrl: '',
        clientId: '',
        clientSecret: '',
        scope: '',
        redirectUri: '',
        clientAuth: 'header',
        accessToken: 'tok',
        refreshToken: '',
        expiresAt: null,
        headerPrefix: 'Token',
      },
    });
    expect(echo.headers.authorization).toBe('Token tok');
  });
});

describe('Copy as cURL matches what is sent', () => {
  it('describes the resolved request without reading files', async () => {
    const curl = await engine.curl({
      projectId: 'none',
      request: makeRequest({
        method: 'POST',
        url: '{{base}}/echo',
        auth: { type: 'basic', username: '{{user}}', password: 'p' },
        body: {
          type: 'multipart',
          fields: [
            { key: 'note', value: "it's @/etc/passwd", kind: 'text', enabled: true },
            { key: 'photo', value: '/not/picked/x.png', kind: 'file', enabled: true },
          ],
        },
      }),
    });
    expect(curl).toContain(`'${server.url}/echo'`);
    expect(curl).toContain(`-H 'Authorization: Basic ${Buffer.from('ada:p').toString('base64')}'`);
    // Text fields use --form-string, so a leading @ or < is never read as a file by curl.
    expect(curl).toContain(`--form-string 'note=it'\\''s @/etc/passwd'`);
    expect(curl).toContain(`-F 'photo=@"/not/picked/x.png"'`);
  });

  // curl ends a -F name at the first `=`, so `x=@/etc/passwd;` would upload /etc/passwd.
  it('refuses a field name that would make curl read another file', async () => {
    const curl = engine.curl({
      projectId: 'none',
      request: makeRequest({
        method: 'POST',
        url: '{{base}}/echo',
        body: {
          type: 'multipart',
          fields: [{ key: 'x=@/etc/passwd;', value: '/picked.png', kind: 'file', enabled: true }],
        },
      }),
    });
    await expect(curl).rejects.toThrow("field name can't be expressed in curl -F");
  });
});
