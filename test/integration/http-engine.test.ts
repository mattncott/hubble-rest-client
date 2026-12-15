import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpEngine } from '../../src/main/services/http-engine';
import { VariableResolver } from '../../src/main/services/variable-resolver';
import { STANDARD_METHODS, type RequestDefinition } from '../../src/shared/models';
import { makeEnvironment, makeRequest, variable } from '../support/builders';
import { emptyJar, RecordingTelemetry, unusedOAuth } from '../support/fakes';
import { nodeHttpFetch } from '../../src/main/services/http-transport';
import { InMemoryStorage } from '../support/in-memory-storage';
import { startTestServer, type EchoBody, type TestServer } from '../support/test-server';

let server: TestServer;
let storage: InMemoryStorage;
let engine: HttpEngine;
let sendCount = 0;

beforeAll(async () => {
  server = await startTestServer();
});
afterAll(async () => {
  await server.close();
});
beforeEach(async () => {
  storage = new InMemoryStorage();
  const env = makeEnvironment({ variables: [variable('base', server.url)] });
  await storage.environments.saveEnvironment(env);
  await storage.settings.updateSettings({ activeEnvironmentId: env.id });
  engine = new HttpEngine(
    new VariableResolver(),
    storage,
    new RecordingTelemetry(),
    nodeHttpFetch,
    emptyJar,
    unusedOAuth,
  );
});

const send = (patch: Partial<RequestDefinition>, sendId = `send-${++sendCount}`) =>
  engine.send({ sendId, projectId: 'none', request: makeRequest(patch) });
const echoOf = (bodyText: string) => JSON.parse(bodyText) as EchoBody;

describe('HttpEngine against a real HTTP server', () => {
  it.each(STANDARD_METHODS.filter((m) => m !== 'HEAD'))('sends %s', async (method) => {
    const result = await send({ method, url: '{{base}}/echo' });
    expect(result.status).toBe(200);
    expect(echoOf(result.bodyText).method).toBe(method);
  });

  it('sends HEAD and gets headers without a body', async () => {
    const result = await send({ method: 'HEAD', url: '{{base}}/echo' });
    expect(result).toMatchObject({ status: 200, bodyText: '', sizeBytes: 0 });
    expect(result.headers).toContainEqual(['content-type', 'application/json']);
  });

  it('sends header rows in table order and with their case, auth after them', async () => {
    const result = await send({
      url: '{{base}}/echo',
      headers: [
        { key: 'X-Zeta', value: '1', enabled: true },
        { key: 'accept', value: 'text/plain', enabled: true },
        { key: 'X-alpha', value: '2', enabled: true },
        { key: 'X-Zeta', value: '3', enabled: true },
      ],
      auth: { type: 'bearer', token: 't' },
    });
    const raw = echoOf(result.bodyText).rawHeaders;
    const names = raw.filter((_, i) => i % 2 === 0);
    expect(names.slice(0, 6)).toEqual([
      'Host',
      'X-Zeta',
      'accept',
      'X-alpha',
      'X-Zeta',
      'Authorization',
    ]);
    expect(raw.slice(2, 10)).toEqual([
      'X-Zeta',
      '1',
      'accept',
      'text/plain',
      'X-alpha',
      '2',
      'X-Zeta',
      '3',
    ]);
  });

  it('sends a custom verb', async () => {
    const result = await send({ method: 'PURGE', url: '{{base}}/echo' });
    expect(echoOf(result.bodyText).method).toBe('PURGE');
  });

  it('sends query params, a JSON body and the bearer header', async () => {
    const result = await send({
      method: 'POST',
      url: '{{base}}/echo',
      params: [{ key: 'page', value: '2', enabled: true }],
      auth: { type: 'bearer', token: 'tok-123' },
      body: { type: 'json', text: '{"name":"hubble"}' },
    });
    const echo = echoOf(result.bodyText);
    expect(echo.url).toBe('/echo?page=2');
    expect(echo.body).toBe('{"name":"hubble"}');
    expect(echo.headers['content-type']).toBe('application/json');
    expect(echo.headers.authorization).toBe('Bearer tok-123');
  });

  it('sends a form-urlencoded body', async () => {
    const result = await send({
      method: 'PUT',
      url: '{{base}}/echo',
      body: {
        type: 'form-urlencoded',
        fields: [
          { key: 'a', value: '1 2', enabled: true },
          { key: 'b', value: 'x&y', enabled: true },
        ],
      },
    });
    const echo = echoOf(result.bodyText);
    expect(echo.body).toBe('a=1+2&b=x%26y');
    expect(echo.headers['content-type']).toBe('application/x-www-form-urlencoded');
  });

  it('sends headers the browser would forbid (Host, Cookie)', async () => {
    const result = await send({
      url: '{{base}}/echo',
      headers: [{ key: 'Cookie', value: 'a=b', enabled: true }],
    });
    expect(echoOf(result.bodyText).headers.cookie).toBe('a=b');
  });

  it('reports timing and the body size in bytes', async () => {
    const result = await send({ url: '{{base}}/bytes/1500' });
    expect(result.sizeBytes).toBe(1500);
    expect(result.timeMs).toBeGreaterThanOrEqual(0);

    const slow = await send({ url: '{{base}}/delay/60' });
    expect(slow.timeMs).toBeGreaterThanOrEqual(50);
  });

  it.each([
    [404, '4xx'],
    [418, '4xx'],
    [500, '5xx'],
    [503, '5xx'],
  ])('returns status %i as a normal response', async (status) => {
    const result = await send({ url: `{{base}}/status/${status}` });
    expect(result.status).toBe(status);
    expect(result.error).toBeUndefined();
    expect(result.bodyText).toBe(`status ${status}`);
  });

  it('decompresses gzip bodies', async () => {
    const result = await send({ url: '{{base}}/gzip' });
    expect(JSON.parse(result.bodyText)).toEqual({ compressed: true });
  });

  it('decodes a non-UTF-8 text body using its charset', async () => {
    expect((await send({ url: '{{base}}/latin1' })).bodyText).toBe('café');
  });

  it('returns binary bodies as base64', async () => {
    const result = await send({ url: '{{base}}/binary' });
    expect(result.bodyText).toBe('');
    expect(Buffer.from(result.bodyBase64 ?? '', 'base64')).toHaveLength(256);
    expect(result.sizeBytes).toBe(256);

    const untyped = await send({ url: '{{base}}/untyped-binary' });
    expect(untyped.bodyBase64).toBe(Buffer.from([0xff, 0xfe, 0x00, 0xc3]).toString('base64'));
  });

  it('cancels a send straight away (the engine registers it before its first await)', async () => {
    const pending = send({ url: '{{base}}/delay/5000' }, 'cancel-me');
    engine.cancel('cancel-me');
    expect((await pending).error).toBe('Request cancelled');
  });

  it('times out using the timeout from settings', async () => {
    await storage.settings.updateSettings({ requestTimeoutMs: 50 });
    const result = await send({ url: '{{base}}/delay/5000' });
    expect(result).toMatchObject({ status: 0, error: 'Request timed out after 50 ms' });
  });

  it('reports a refused connection readably, even on a "bad port" that fetch would block', async () => {
    const result = await send({ url: 'http://127.0.0.1:1/' });
    expect(result.status).toBe(0);
    expect(result.error).toContain('Connection refused');
    expect(result.error).toContain('ECONNREFUSED');
  });

  it('reports unresolved variables alongside the response', async () => {
    const result = await send({ url: '{{base}}/echo?x={{missing}}' });
    expect(result.unresolved).toEqual(['missing']);
  });
});
