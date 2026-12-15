/**
 * Phase 2 bodies and auth on the wire: the real engine and transport against the local test
 * server. Files are read only when main recorded them as dialog-picked (Settings.pickedFiles).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpEngine } from '../../src/main/services/http-engine';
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

  it('sends a binary body byte for byte as application/octet-stream', async () => {
    const echo = await echoOf({ body: { type: 'binary', filePath: blob } });
    expect(Buffer.from(echo.bodyBase64, 'base64')).toEqual(BYTES);
    expect(echo.headers['content-type']).toBe('application/octet-stream');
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
