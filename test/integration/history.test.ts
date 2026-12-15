/** Response history through the real engine, transport and JsonFileStorage on disk. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpEngine } from '../../src/main/services/http-engine';
import { JsonFileStorage } from '../../src/main/services/storage/json-file-storage';
import { VariableResolver } from '../../src/main/services/variable-resolver';
import { MAX_HISTORY_BODY_BYTES, MAX_HISTORY_ENTRIES } from '../../src/shared/constants';
import type { RequestDefinition } from '../../src/shared/models';
import { makeEnvironment, makeProject, makeRequest, variable } from '../support/builders';
import { emptyJar, FakeCipher, RecordingTelemetry, unusedOAuth } from '../support/fakes';
import { nodeHttpFetch } from '../../src/main/services/http-transport';
import { startTestServer, type TestServer } from '../support/test-server';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(async () => {
  await server.close();
});

let root: string;
let storage: JsonFileStorage;
let engine: HttpEngine;
beforeEach(async (context) => {
  root = await mkdtemp(join(tmpdir(), 'hubble-history-'));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  storage = new JsonFileStorage(join(root, 'data'), new FakeCipher());
  const env = makeEnvironment({
    variables: [variable('base', server.url), variable('token', 'ENV-SECRET', { secret: true })],
  });
  await storage.saveEnvironment(env);
  await storage.updateSettings({ activeEnvironmentId: env.id });
  engine = new HttpEngine(
    new VariableResolver(),
    storage,
    new RecordingTelemetry(),
    nodeHttpFetch,
    emptyJar,
    unusedOAuth,
  );
});

const historyFile = (id: string) => join(root, 'data', 'history', `${id}.json`);
/** History is only written for requests that exist in a saved project. */
const save = (...items: RequestDefinition[]) =>
  storage.saveProject(makeProject({ id: 'p', items }));
/** Sends, then waits for the background history write. */
const send = async (request: RequestDefinition, sendId = 's') => {
  await save(request);
  const result = await engine.send({ sendId, projectId: 'p', request });
  await engine.historyWritten();
  return result;
};
/** The newest full entry (the list holds summaries only). */
const latest = async (requestId: string) =>
  storage.getHistoryEntry(requestId, (await storage.listHistory(requestId))[0]?.id ?? 'none');

describe('response history', () => {
  it('stores the response with the URL as typed, and no request headers or auth', async () => {
    const request = makeRequest({
      method: 'post',
      url: '{{base}}/echo',
      params: [{ key: 'q', value: '{{token}}', enabled: true }],
      headers: [{ key: 'X-Secret-Header', value: 'HEADER-SECRET', enabled: true }],
      auth: { type: 'apikey', key: 'api_key', value: 'AUTH-SECRET', addTo: 'query' },
      body: { type: 'json', text: '{}' },
    });
    const result = await send(request);
    expect(result.status).toBe(200);

    const entry = await latest(request.id);
    expect(entry).toMatchObject({
      method: 'POST',
      url: '{{base}}/echo?q={{token}}',
      status: 200,
      statusText: 'OK',
      contentType: 'application/json',
      sizeBytes: result.sizeBytes,
      truncated: false,
    });
    // The echoed body is the response, so it holds the secrets: check the stored entry fields
    // other than the response body.
    const stored = JSON.stringify({ ...entry, bodyText: '', headers: [] });
    for (const secret of ['ENV-SECRET', 'HEADER-SECRET', 'AUTH-SECRET', server.url]) {
      expect(stored).not.toContain(secret);
    }
    expect(await readFile(historyFile(request.id), 'utf8')).toContain('"schemaVersion": 1');
  });

  it('does not store the auth header of a request whose response does not echo it', async () => {
    const request = makeRequest({
      url: '{{base}}/status/201',
      method: 'POST',
      auth: { type: 'basic', username: 'u', password: 'BASIC-SECRET' },
      headers: [{ key: 'Authorization', value: 'HEADER-SECRET', enabled: false }],
    });
    await send(request);
    const onDisk = await readFile(historyFile(request.id), 'utf8');
    expect(onDisk).not.toContain('SECRET');
    expect(onDisk).not.toContain(Buffer.from('u:BASIC-SECRET').toString('base64'));
  });

  it('seals stored bodies and never stores Set-Cookie', async () => {
    const text = makeRequest({
      url: `{{base}}/set-cookie?c=${encodeURIComponent('sid=COOKIE-SECRET; Path=/')}`,
    });
    const echo = makeRequest({
      method: 'POST',
      url: '{{base}}/echo',
      body: { type: 'raw', language: 'text', text: 'BODY-SECRET' },
    });
    const binary = makeRequest({ url: '{{base}}/png' });
    for (const request of [text, echo, binary]) await send(request);

    const onDisk = await Promise.all(
      [text, echo, binary].map((r) => readFile(historyFile(r.id), 'utf8')),
    );
    // The URL as typed is stored on purpose (it carries the cookie here): check everything else.
    const withoutUrls = onDisk.map((f) => f.replace(/"url": ".*"/g, ''));
    expect(withoutUrls.join()).not.toMatch(/COOKIE-SECRET|BODY-SECRET|set-cookie/i);
    expect(onDisk[2]).not.toContain(Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'));
    for (const file of onDisk) expect(file).toContain('"$enc"');
    // Read back unsealed.
    expect((await latest(echo.id))?.bodyText).toContain('BODY-SECRET');
    expect((await latest(binary.id))?.bodyBase64).toBe(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64'),
    );
  });

  it('writes no history for a request deleted while its send was in flight', async () => {
    const request = makeRequest({ url: '{{base}}/delay/100' });
    await save(request);
    const pending = engine.send({ sendId: 'x', projectId: 'p', request });
    await save(); // The request is deleted mid-send.
    expect((await pending).status).toBe(200);
    await engine.historyWritten();
    expect(await storage.listHistory(request.id)).toEqual([]);
  });

  it(`keeps the newest ${String(MAX_HISTORY_ENTRIES)} responses, newest first`, async () => {
    const request = makeRequest({ url: '{{base}}/bytes/1' });
    for (let i = 0; i < MAX_HISTORY_ENTRIES + 2; i++) {
      await send({ ...request, url: `{{base}}/bytes/${String(i + 1)}` });
    }
    const list = await storage.listHistory(request.id);
    expect(list).toHaveLength(MAX_HISTORY_ENTRIES);
    expect(list[0]?.sizeBytes).toBe(MAX_HISTORY_ENTRIES + 2);
    expect(list.at(-1)?.sizeBytes).toBe(3);
  });

  it('cuts stored bodies at 1 MB and flags them, keeping the full response for display', async () => {
    const request = makeRequest({ url: `{{base}}/bytes/${String(MAX_HISTORY_BODY_BYTES + 10)}` });
    const result = await send(request);
    expect(result.bodyText).toHaveLength(MAX_HISTORY_BODY_BYTES + 10);
    expect(result.truncated).toBe(false);

    const entry = await latest(request.id);
    expect(entry?.bodyText).toHaveLength(MAX_HISTORY_BODY_BYTES);
    expect(entry).toMatchObject({ truncated: true, sizeBytes: MAX_HISTORY_BODY_BYTES + 10 });
  });

  it('cuts binary bodies too', async () => {
    const request = makeRequest({ url: '{{base}}/binary' });
    await send(request);
    const entry = await latest(request.id);
    expect(Buffer.from(entry?.bodyBase64 ?? '', 'base64')).toHaveLength(256);
    expect(entry).toMatchObject({ bodyText: '', truncated: false });
  });

  it('records errors and timeouts, but not cancelled sends', async () => {
    const refused = makeRequest({ url: 'http://127.0.0.1:1/' });
    await send(refused);
    expect((await storage.listHistory(refused.id))[0]?.error).toContain('Connection refused');

    const cancelled = makeRequest({ url: '{{base}}/delay/5000' });
    await save(cancelled);
    const pending = engine.send({ sendId: 'cancel-me', projectId: 'p', request: cancelled });
    engine.cancel('cancel-me');
    expect((await pending).error).toBe('Request cancelled');
    await engine.historyWritten();
    expect(await storage.listHistory(cancelled.id)).toEqual([]);

    await storage.updateSettings({ requestTimeoutMs: 30 });
    const slow = makeRequest({ url: '{{base}}/delay/5000' });
    await send(slow);
    expect((await storage.listHistory(slow.id))[0]?.error).toBe('Request timed out after 30 ms');
  });

  it('records nothing when history is turned off', async () => {
    await storage.updateSettings({ saveHistory: false });
    const request = makeRequest({ url: '{{base}}/echo' });
    await send(request);
    expect(await storage.listHistory(request.id)).toEqual([]);
  });

  it('survives a restart and is deleted per request or all at once', async () => {
    const a = makeRequest({ url: '{{base}}/status/200' });
    const b = makeRequest({ url: '{{base}}/status/404' });
    await save(a, b);
    await engine.send({ sendId: 'a', projectId: 'p', request: a });
    await engine.send({ sendId: 'b', projectId: 'p', request: b });
    await engine.historyWritten();
    const reopened = new JsonFileStorage(join(root, 'data'), new FakeCipher());
    expect((await reopened.listHistory(b.id))[0]?.status).toBe(404);

    await reopened.deleteHistory([a.id]);
    expect(await reopened.listHistory(a.id)).toEqual([]);
    expect(await reopened.listHistory(b.id)).toHaveLength(1);
    await reopened.deleteHistory(null);
    expect(await reopened.listHistory(b.id)).toEqual([]);
  });
});
