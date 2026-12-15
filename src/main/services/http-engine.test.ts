import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../test/support/builders';
import { emptyJar, RecordingTelemetry, unusedOAuth } from '../../../test/support/fakes';
import { InMemoryStorage } from '../../../test/support/in-memory-storage';
import {
  MAX_HISTORY_BODY_BYTES,
  MAX_PICKED_FILES,
  MAX_RESPONSE_BYTES,
} from '../../shared/constants';
import type { Auth, KeyValue, OAuth2Auth, RequestDefinition } from '../../shared/models';
import type { CookieHooks, TransportInit } from './http-transport';
import { HttpEngine, prepareRequest, toTransportInit } from './http-engine';
import { VariableResolver } from './variable-resolver';

const row = (key: string, value: string, enabled = true): KeyValue => ({ key, value, enabled });

const oauth2 = (patch: Partial<OAuth2Auth> = {}): OAuth2Auth => ({
  type: 'oauth2',
  grantType: 'client_credentials',
  accessTokenUrl: 'https://id.test/token',
  authUrl: '',
  clientId: 'cid',
  clientSecret: 'cs',
  scope: '',
  redirectUri: '',
  clientAuth: 'header',
  accessToken: '',
  refreshToken: '',
  expiresAt: null,
  headerPrefix: 'Bearer',
  ...patch,
});

describe('prepareRequest', () => {
  const build = (patch: Partial<RequestDefinition>) => {
    const p = prepareRequest(makeRequest(patch));
    return {
      url: p.url,
      body: p.body,
      init: {
        method: p.method,
        headers: new Headers(p.headers),
        body: p.body?.kind === 'text' ? p.body.text : undefined,
      },
    };
  };
  const headersOf = (patch: Partial<RequestDefinition>) =>
    Object.fromEntries(build(patch).init.headers.entries());

  it('upper-cases the method, adds http:// when the scheme is missing and appends params', () => {
    const { url, init } = build({
      method: 'patch',
      url: '  localhost:8080/a ',
      params: [row('q', '1'), row('off', '2', false)],
    });
    expect(init.method).toBe('PATCH');
    expect(url.href).toBe('http://localhost:8080/a?q=1');
    expect(init.body).toBeUndefined();
  });

  it('rejects invalid URLs and non-HTTP protocols with a readable message', () => {
    expect(() => build({ url: 'http://exa mple.com' })).toThrow('Invalid URL');
    expect(() => build({ url: 'ftp://example.com/file' })).toThrow('Unsupported protocol: ftp:');
  });

  it('sends enabled, named headers and rejects invalid header names', () => {
    expect(
      headersOf({ headers: [row(' X-A ', '1'), row('X-Off', '2', false), row(' ', 'x')] }),
    ).toEqual({ 'x-a': '1' });
    expect(() => build({ headers: [row('Bad Header', 'x')] })).toThrow(
      'Invalid header: Bad Header',
    );
  });

  it('adds a bearer header with the default or a custom prefix, and none for an empty token', () => {
    expect(headersOf({ auth: { type: 'bearer', token: 't1' } }).authorization).toBe('Bearer t1');
    expect(
      headersOf({ auth: { type: 'bearer', token: 't2', prefix: 'Token' } }).authorization,
    ).toBe('Token t2');
    expect(headersOf({ auth: { type: 'bearer', token: 't3', prefix: '' } }).authorization).toBe(
      't3',
    );
    expect(headersOf({ auth: { type: 'bearer', token: '' } }).authorization).toBeUndefined();
  });

  it('bearer auth overrides a manual Authorization header', () => {
    const headers = headersOf({
      headers: [row('Authorization', 'Basic x')],
      auth: { type: 'bearer', token: 't' },
    });
    expect(headers.authorization).toBe('Bearer t');
  });

  it('sends a JSON body as-is with a default Content-Type', () => {
    const { init } = build({ method: 'POST', body: { type: 'json', text: '{"a": 1}' } });
    expect(init.body).toBe('{"a": 1}');
    expect(init.headers.get('content-type')).toBe('application/json');
  });

  it('keeps a Content-Type the user set', () => {
    const headers = headersOf({
      method: 'POST',
      headers: [row('content-type', 'application/vnd.api+json')],
      body: { type: 'json', text: '{}' },
    });
    expect(headers['content-type']).toBe('application/vnd.api+json');
  });

  it('encodes enabled form fields with a default Content-Type', () => {
    const { init } = build({
      method: 'POST',
      body: {
        type: 'form-urlencoded',
        fields: [row('a b', '1&2'), row('off', 'x', false), row('', 'no-key')],
      },
    });
    expect(init.body).toBe('a+b=1%262');
    expect(init.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
  });

  it('does not send unsupported bodies', () => {
    expect(
      build({ method: 'POST', body: { type: 'unsupported', original: {} } }).init.body,
    ).toBeUndefined();
  });

  it.each(['GET', 'HEAD'])('refuses a body on %s', (method) => {
    expect(() => build({ method, body: { type: 'json', text: '{}' } })).toThrow(
      `${method} requests cannot have a body`,
    );
  });

  describe('auth', () => {
    const authHeader = (auth: Auth) => headersOf({ auth }).authorization;

    it('encodes basic credentials as UTF-8', () => {
      expect(authHeader({ type: 'basic', username: 'ü', password: 'p:w' })).toBe(
        `Basic ${Buffer.from('ü:p:w').toString('base64')}`,
      );
      expect(authHeader({ type: 'basic', username: '', password: '' })).toBeUndefined();
    });

    it('adds an API key as a header or appended to the query', () => {
      expect(
        headersOf({ auth: { type: 'apikey', key: 'X-Key', value: 'k', addTo: 'header' } }),
      ).toMatchObject({ 'x-key': 'k' });
      expect(
        build({
          url: 'http://a.test/p?x=a%20b',
          auth: { type: 'apikey', key: 'api key', value: 'v&1', addTo: 'query' },
        }).url.href,
      ).toBe('http://a.test/p?x=a%20b&api%20key=v%261');
      expect(
        build({
          url: 'http://a.test/',
          auth: { type: 'apikey', key: 'k', value: 'v', addTo: 'query' },
        }).url.search,
      ).toBe('?k=v');
      expect(() =>
        build({ auth: { type: 'apikey', key: 'bad key', value: 'v', addTo: 'header' } }),
      ).toThrow('Invalid header');
    });

    it('sends an OAuth 2.0 access token with its prefix', () => {
      expect(authHeader(oauth2({ accessToken: 'at', headerPrefix: 'Token' }))).toBe('Token at');
      expect(authHeader(oauth2())).toBeUndefined();
    });
  });

  describe('bodies', () => {
    it('sends raw text with a Content-Type per language unless set', () => {
      const xml = build({ method: 'POST', body: { type: 'raw', language: 'xml', text: '<a/>' } });
      expect(xml.init.body).toBe('<a/>');
      expect(xml.init.headers.get('content-type')).toBe('application/xml');
      const custom = build({
        method: 'POST',
        headers: [row('Content-Type', 'text/x')],
        body: { type: 'raw', language: 'html', text: '' },
      });
      expect(custom.init.headers.get('content-type')).toBe('text/x');
    });

    it('sends GraphQL as JSON, omitting blank variables and rejecting invalid ones', () => {
      const withVars = build({
        method: 'POST',
        body: { type: 'graphql', query: '{ a }', variables: '{"id": 1}' },
      });
      expect(JSON.parse(withVars.init.body ?? '')).toEqual({
        query: '{ a }',
        variables: { id: 1 },
      });
      expect(withVars.init.headers.get('content-type')).toBe('application/json');
      const blank = build({
        method: 'POST',
        body: { type: 'graphql', query: 'q', variables: ' ' },
      });
      expect(blank.init.body).toBe('{"query":"q"}');
      expect(() =>
        build({ method: 'POST', body: { type: 'graphql', query: 'q', variables: '{' } }),
      ).toThrow('GraphQL variables are not valid JSON');
    });

    it('describes multipart fields and drops a user Content-Type', () => {
      const { body, init } = build({
        method: 'POST',
        headers: [row('Content-Type', 'multipart/form-data; boundary=x')],
        body: {
          type: 'multipart',
          fields: [
            { key: 'a', value: '1', kind: 'text', enabled: true },
            { key: 'off', value: '2', kind: 'text', enabled: false },
            { key: 'f', value: '/tmp/x', kind: 'file', enabled: true },
          ],
        },
      });
      expect(body).toEqual({
        kind: 'multipart',
        fields: [
          { name: 'a', value: '1', file: false },
          { name: 'f', value: '/tmp/x', file: true },
        ],
      });
      expect(init.headers.has('content-type')).toBe(false);
      expect(() =>
        build({
          method: 'POST',
          body: {
            type: 'multipart',
            fields: [{ key: 'f', value: '', kind: 'file', enabled: true }],
          },
        }),
      ).toThrow('Pick a file for field "f"');
    });

    it('describes a binary body as a file with a default Content-Type', () => {
      const { body, init } = build({ method: 'PUT', body: { type: 'binary', filePath: '/x.bin' } });
      expect(body).toEqual({ kind: 'file', path: '/x.bin' });
      expect(init.headers.get('content-type')).toBe('application/octet-stream');
      expect(() => build({ method: 'PUT', body: { type: 'binary', filePath: '' } })).toThrow(
        'Pick a file',
      );
    });
  });
});

describe('toTransportInit', () => {
  let dir: string;
  let file: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'hubble-engine-'));
    file = join(dir, 'data.bin');
    await writeFile(file, 'FILEDATA');
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const prepared = (body: RequestDefinition['body']) =>
    prepareRequest(makeRequest({ method: 'POST', body }));
  /** Reads the streamed body the way the transport would, once per hop. */
  const uploaded = async (init: TransportInit): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of init.upload?.open() ?? []) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks).toString();
  };

  it('streams a binary body only from a picked file, with its size', async () => {
    const { init } = await toTransportInit(prepared({ type: 'binary', filePath: file }), [file]);
    expect(init.body).toBeUndefined(); // Not read into memory.
    expect(init.upload?.length).toBe(8);
    expect(await uploaded(init)).toBe('FILEDATA');
    expect(await uploaded(init)).toBe('FILEDATA'); // Opened again for a redirect hop.
    expect(init.redirect).toBe('follow');
    await expect(toTransportInit(prepared({ type: 'binary', filePath: file }), [])).rejects.toThrow(
      'File not allowed',
    );
    const missing = join(dir, 'missing');
    await expect(
      toTransportInit(prepared({ type: 'binary', filePath: missing }), [missing]),
    ).rejects.toThrow('Cannot read file');
    await expect(
      toTransportInit(prepared({ type: 'binary', filePath: dir }), [dir]),
    ).rejects.toThrow(`Cannot read file ${dir}: not a file`);
  });

  it('streams multipart with a matching boundary and its exact length', async () => {
    const { init } = await toTransportInit(
      prepared({
        type: 'multipart',
        fields: [
          { key: 'note', value: 'hi\nthere', kind: 'text', enabled: true },
          { key: 'a"b\r', value: 'é', kind: 'text', enabled: true },
          { key: 'doc', value: file, kind: 'file', enabled: true },
        ],
      }),
      [file],
    );
    const type = new Headers(init.headers).get('content-type') ?? '';
    const boundary = /boundary=(.+)$/.exec(type)?.[1] ?? 'missing';
    const text = await uploaded(init);
    expect(type).toMatch(/^multipart\/form-data; boundary=/);
    expect(text).toContain(`--${boundary}\r\n`);
    expect(text).toContain('name="note"\r\n\r\nhi\r\nthere\r\n');
    expect(text).toContain('name="a%22b%0D%0A"\r\n\r\né\r\n');
    expect(text).toContain(
      'name="doc"; filename="data.bin"\r\nContent-Type: application/octet-stream\r\n\r\nFILEDATA\r\n',
    );
    expect(text.endsWith(`--${boundary}--\r\n`)).toBe(true);
    expect(init.upload?.length).toBe(Buffer.byteLength(text));
    expect(await uploaded(init)).toBe(text);
  });
});

describe('HttpEngine.send', () => {
  let storage: InMemoryStorage;
  let telemetry: RecordingTelemetry;
  let calls: { url: string; init: RequestInit }[];

  const engineWith = (
    fetchImpl: typeof fetch,
    cookies: CookieHooks = emptyJar,
    oauth: ConstructorParameters<typeof HttpEngine>[5] = unusedOAuth,
  ) => new HttpEngine(new VariableResolver(), storage, telemetry, fetchImpl, cookies, oauth);
  const replying =
    (response: () => Response): typeof fetch =>
    (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        init: init ?? {},
      });
      return Promise.resolve(response());
    };
  const send = (engine: HttpEngine, request: RequestDefinition, projectId = 'p1') =>
    engine.send({ sendId: 's1', projectId, request });

  beforeEach(() => {
    storage = new InMemoryStorage();
    telemetry = new RecordingTelemetry();
    calls = [];
  });

  it('resolves project variables before the active environment', async () => {
    const env = makeEnvironment({ variables: [variable('host', 'env.test'), variable('v', 'E')] });
    await storage.environments.saveEnvironment(env);
    await storage.settings.updateSettings({ activeEnvironmentId: env.id });
    await storage.workspace.saveProject(
      makeProject({ id: 'p1', variables: [variable('host', 'project.test')] }),
    );
    const engine = engineWith(replying(() => new Response('ok')));

    const result = await send(engine, makeRequest({ url: 'http://{{host}}/{{v}}/{{nope}}' }));

    expect(calls[0]?.url).toBe('http://project.test/E/%7B%7Bnope%7D%7D');
    expect(result.unresolved).toEqual(['nope']);
  });

  it('works for a project that is not saved yet and an environment that no longer exists', async () => {
    await storage.settings.updateSettings({ activeEnvironmentId: 'gone' });
    const engine = engineWith(replying(() => new Response('ok')));
    const result = await send(engine, makeRequest({ url: 'http://x.test/' }), 'unsaved');
    expect(result.status).toBe(200);
  });

  it('returns status, headers, timing, size and decoded text', async () => {
    const engine = engineWith(
      replying(
        () =>
          new Response('{"ok":true}', {
            status: 201,
            statusText: 'Created',
            headers: { 'content-type': 'application/json', 'x-a': '1' },
          }),
      ),
    );
    const result = await send(engine, makeRequest());
    expect(result).toMatchObject({
      status: 201,
      statusText: 'Created',
      bodyText: '{"ok":true}',
      contentType: 'application/json',
      sizeBytes: 11,
      truncated: false,
    });
    expect(result.headers).toContainEqual(['x-a', '1']);
    expect(result.timeMs).toBeGreaterThanOrEqual(0);
    expect(result.bodyBase64).toBeUndefined();
    expect(telemetry.events).toEqual([
      { event: 'request_sent', props: { method: 'GET', statusClass: '2xx' } },
    ]);
  });

  it('never reports the URL to telemetry and labels custom verbs', async () => {
    const engine = engineWith(replying(() => new Response(null, { status: 404 })));
    await send(engine, makeRequest({ method: 'PURGE', url: 'http://private.test/secret' }));
    expect(telemetry.events).toEqual([
      { event: 'request_sent', props: { method: 'CUSTOM', statusClass: '4xx' } },
    ]);
  });

  it('returns an error result without calling fetch when the request is invalid', async () => {
    const engine = engineWith(replying(() => new Response('')));
    const result = await send(engine, makeRequest({ url: 'ftp://x' }));
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ status: 0, error: 'Unsupported protocol: ftp:' });
  });

  it('passes the transport’s readable network error through as the result error', async () => {
    const engine = engineWith(() =>
      Promise.reject(new Error('Connection refused (127.0.0.1:1) [ECONNREFUSED]')),
    );
    const result = await send(engine, makeRequest());
    expect(result).toMatchObject({
      status: 0,
      error: 'Connection refused (127.0.0.1:1) [ECONNREFUSED]',
    });
    expect(telemetry.events[0]?.props?.statusClass).toBe('error');
  });

  it('reports non-Error rejections as text', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-Error rejection is the point.
    const engine = engineWith(() => Promise.reject('boom'));
    expect((await send(engine, makeRequest())).error).toBe('boom');
  });

  /** A fetch that never answers until its signal aborts. `started` resolves once it is called. */
  let markStarted: () => void;
  let started: Promise<void>;
  beforeEach(() => {
    started = new Promise((resolve) => (markStarted = resolve));
  });
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new Error('aborted'));
      });
      markStarted();
    });

  it('cancels an in-flight request by send id', async () => {
    const engine = engineWith(hanging);
    const pending = send(engine, makeRequest());
    await started;
    engine.cancel('s1');
    expect((await pending).error).toBe('Request cancelled');
    engine.cancel('s1'); // Cancelling a finished send is a no-op.
  });

  it('a cancel while settings are still loading never starts the fetch', async () => {
    let releaseSettings: () => void = () => undefined;
    const settingsHeld = new Promise<void>((resolve) => {
      releaseSettings = resolve;
    });
    const realGetSettings = storage.settings.getSettings.bind(storage.settings);
    vi.spyOn(storage.settings, 'getSettings').mockImplementation(async () => {
      await settingsHeld;
      return realGetSettings();
    });
    const fetchImpl = vi.fn<typeof fetch>();
    const engine = engineWith(fetchImpl);

    const pending = send(engine, makeRequest());
    engine.cancel('s1');
    releaseSettings();

    expect((await pending).error).toBe('Request cancelled');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('times out after the configured timeout', async () => {
    await storage.settings.updateSettings({ requestTimeoutMs: 20 });
    const result = await send(engineWith(hanging), makeRequest());
    expect(result.error).toBe('Request timed out after 20 ms');
  });

  it('truncates bodies over the display limit and reports the declared size', async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    const chunks = Math.ceil(MAX_RESPONSE_BYTES / chunk.byteLength) + 1;
    const declared = chunks * chunk.byteLength;
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ < chunks) controller.enqueue(chunk);
        else controller.close();
      },
    });
    const engine = engineWith(
      replying(
        () =>
          new Response(stream, {
            headers: {
              'content-type': 'application/octet-stream',
              'content-length': `${declared}`,
            },
          }),
      ),
    );
    const result = await send(engine, makeRequest());
    expect(result.truncated).toBe(true);
    expect(result.sizeBytes).toBe(declared);
    expect(Buffer.from(result.bodyBase64 ?? '', 'base64').byteLength).toBe(MAX_RESPONSE_BYTES);
  });

  describe('body decoding', () => {
    const decode = async (
      body: ConstructorParameters<typeof Response>[0],
      contentType?: string,
    ) => {
      const headers: Record<string, string> = contentType ? { 'content-type': contentType } : {};
      return send(engineWith(replying(() => new Response(body, { headers }))), makeRequest());
    };

    it('decodes text with its declared charset', async () => {
      const result = await decode(
        new Uint8Array([0x63, 0x61, 0x66, 0xe9]),
        'text/plain; charset=latin1',
      );
      expect(result.bodyText).toBe('café');
    });

    it('falls back to UTF-8 for an unknown charset label', async () => {
      expect((await decode('héllo', 'text/plain; charset=bogus')).bodyText).toBe('héllo');
    });

    it.each(['application/problem+json', 'application/xml', 'application/yaml'])(
      'treats %s as text',
      async (type) => {
        expect((await decode('x', type)).bodyText).toBe('x');
      },
    );

    it('returns binary types as base64', async () => {
      const result = await decode(new Uint8Array([0, 1, 255]), 'image/png');
      expect(result).toMatchObject({ bodyText: '', bodyBase64: 'AAH/' });
    });

    it('sniffs untyped bodies: UTF-8 as text, anything else as binary', async () => {
      expect((await decode('plain')).bodyText).toBe('plain');
      expect((await decode(new Uint8Array([0xff, 0xfe]))).bodyBase64).toBe('//4=');
    });

    it('handles a response without a body', async () => {
      const result = await decode(null);
      expect(result).toMatchObject({ bodyText: '', sizeBytes: 0 });
    });
  });

  describe('history', () => {
    /** Adds the request to project p1 (history is kept only for saved requests), sends it and
     * waits for the background history write. */
    const recorded = async (engine: HttpEngine, request: RequestDefinition) => {
      const project = await storage.workspace
        .getProject('p1')
        .catch(() => makeProject({ id: 'p1' }));
      await storage.workspace.saveProject({ ...project, items: [...project.items, request] });
      const result = await send(engine, request);
      await engine.historyWritten();
      return result;
    };
    /** The newest full entry (the list holds summaries only). */
    const latest = async (requestId: string) =>
      storage.history.getHistoryEntry(
        requestId,
        (await storage.history.listHistory(requestId))[0]?.id ?? 'none',
      );

    it('stores the unresolved request and the response, newest first', async () => {
      await storage.workspace.saveProject(
        makeProject({ id: 'p1', variables: [variable('h', 'x.test')] }),
      );
      const request = makeRequest({
        id: 'r1',
        method: 'post',
        url: 'http://{{h}}/a',
        params: [row('q', '{{h}}')],
        headers: [row('Authorization', 'secret')],
        body: { type: 'json', text: '{}' },
      });
      const engine = engineWith(replying(() => new Response('pong', { status: 201 })));
      await recorded(engine, request);
      const entry = await latest('r1');
      expect(entry).toMatchObject({
        method: 'POST',
        url: 'http://{{h}}/a?q={{h}}',
        status: 201,
        bodyText: 'pong',
        truncated: false,
      });
      expect(JSON.stringify(entry)).not.toContain('secret');
      expect(JSON.stringify(entry)).not.toContain('x.test');
    });

    it('stores network errors but not cancelled sends, and nothing when disabled', async () => {
      const failing = engineWith(() => Promise.reject(new Error('down')));
      await recorded(failing, makeRequest({ id: 'r2' }));
      expect((await storage.history.listHistory('r2'))[0]?.error).toBe('down');

      const engine = engineWith(hanging);
      const pending = recorded(engine, makeRequest({ id: 'r3' }));
      await started;
      engine.cancel('s1');
      await pending;
      expect(await storage.history.listHistory('r3')).toEqual([]);

      await storage.settings.updateSettings({ saveHistory: false });
      await recorded(failing, makeRequest({ id: 'r4' }));
      expect(await storage.history.listHistory('r4')).toEqual([]);
    });

    it('caps stored text and binary bodies at 1 MB', async () => {
      const big = 'a'.repeat(MAX_HISTORY_BODY_BYTES + 10);
      await recorded(engineWith(replying(() => new Response(big))), makeRequest({ id: 't' }));
      const text = await latest('t');
      expect(text?.bodyText.length).toBe(MAX_HISTORY_BODY_BYTES);
      expect(text?.truncated).toBe(true);

      const bin = new Uint8Array(MAX_HISTORY_BODY_BYTES + 10);
      const headers = { 'content-type': 'image/png' };
      await recorded(
        engineWith(replying(() => new Response(bin, { headers }))),
        makeRequest({ id: 'b' }),
      );
      const binary = await latest('b');
      expect(Buffer.from(binary?.bodyBase64 ?? '', 'base64').byteLength).toBeLessThanOrEqual(
        MAX_HISTORY_BODY_BYTES + 2,
      );
      expect(binary?.truncated).toBe(true);
    });

    it('a history write failure does not fail the send', async () => {
      vi.spyOn(storage.history, 'addHistory').mockRejectedValue(new Error('disk full'));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await recorded(engineWith(replying(() => new Response('ok'))), makeRequest());
      expect(result.status).toBe(200);
    });

    it('returns the response without waiting for the history write', async () => {
      let finish = (): void => undefined;
      vi.spyOn(storage.history, 'addHistory').mockReturnValue(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      const request = makeRequest();
      await storage.workspace.saveProject(makeProject({ id: 'p1', items: [request] }));
      const engine = engineWith(replying(() => new Response('ok')));
      // Would never resolve if send awaited the (stuck) history write.
      expect((await send(engine, request)).status).toBe(200);
      let written = false;
      void engine.historyWritten().then(() => {
        written = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(written).toBe(false);
      finish();
      await engine.historyWritten();
      expect(written).toBe(true);
    });

    it('keeps recording after a history write that rejected', async () => {
      const engine = engineWith(replying(() => new Response('ok')));
      const internals = engine as unknown as { record: (...args: unknown[]) => Promise<void> };
      vi.spyOn(internals, 'record').mockRejectedValueOnce(new Error('boom'));
      await recorded(engine, makeRequest({ id: 'first' }));
      await recorded(engine, makeRequest({ id: 'second' }));
      expect(await storage.history.listHistory('second')).toHaveLength(1);
    });

    it('stores response headers without Set-Cookie', async () => {
      const headers = new Headers([
        ['set-cookie', 'sid=1'],
        ['x-kept', '1'],
      ]);
      await recorded(
        engineWith(replying(() => new Response('ok', { headers }))),
        makeRequest({ id: 'sc' }),
      );
      const entry = await latest('sc');
      expect(entry?.headers).toEqual([
        ['content-type', 'text/plain;charset=UTF-8'],
        ['x-kept', '1'],
      ]);
    });
  });

  it('passes the cookie jar to the transport only when cookies are enabled', async () => {
    const jar: CookieHooks = { get: () => Promise.resolve(''), store: () => Promise.resolve() };
    const engine = engineWith(
      replying(() => new Response('ok')),
      jar,
    );
    await send(engine, makeRequest());
    expect((calls[0]?.init as { cookies?: unknown }).cookies).toBe(jar);
    await storage.settings.updateSettings({ cookiesEnabled: false });
    await send(engine, makeRequest());
    expect((calls[1]?.init as { cookies?: unknown }).cookies).toBeUndefined();
  });

  describe('OAuth 2.0 refresh', () => {
    const expired = oauth2({ accessToken: 'old', refreshToken: 'rt', expiresAt: 1 });

    it('refreshes an expired token first and returns the new tokens', async () => {
      const tokens = { accessToken: 'new', refreshToken: 'rt2', expiresAt: Date.now() + 60_000 };
      const refresh = vi.fn().mockResolvedValue(tokens);
      const engine = engineWith(
        replying(() => new Response('ok')),
        undefined,
        { refresh },
      );
      const result = await send(engine, makeRequest({ auth: expired }));
      expect(refresh).toHaveBeenCalledOnce();
      expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer new');
      expect(result.tokens).toEqual(tokens);
    });

    it('also refreshes a token that expires within 30 s', async () => {
      const refresh = vi
        .fn()
        .mockResolvedValue({ accessToken: 'new', refreshToken: 'rt', expiresAt: null });
      const engine = engineWith(
        replying(() => new Response('ok')),
        undefined,
        { refresh },
      );
      await send(engine, makeRequest({ auth: { ...expired, expiresAt: Date.now() + 10_000 } }));
      expect(refresh).toHaveBeenCalledOnce();
    });

    it('reports a failed refresh without sending', async () => {
      const refresh = vi.fn().mockRejectedValue(new Error('invalid_grant'));
      const engine = engineWith(
        replying(() => new Response('ok')),
        undefined,
        { refresh },
      );
      const result = await send(engine, makeRequest({ auth: expired }));
      expect(result.error).toBe('Token refresh failed: invalid_grant');
      expect(calls).toEqual([]);
    });

    it('sends what is there when there is no refresh token or it has not expired', async () => {
      const refresh = vi.fn();
      const engine = engineWith(
        replying(() => new Response('ok')),
        undefined,
        { refresh },
      );
      await send(engine, makeRequest({ auth: { ...expired, refreshToken: '' } }));
      await send(engine, makeRequest({ auth: { ...expired, expiresAt: Date.now() + 60_000 } }));
      expect(refresh).not.toHaveBeenCalled();
    });
  });
});

describe('HttpEngine.allowFile', () => {
  it('remembers picked files, newest first, without duplicates and capped', async () => {
    const storage = new InMemoryStorage();
    const engine = new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      fetch,
      emptyJar,
      unusedOAuth,
    );
    for (let i = 0; i < MAX_PICKED_FILES + 1; i++) await engine.allowFile(`/f${String(i)}`);
    await engine.allowFile('/f5');
    const { pickedFiles } = await storage.settings.getSettings();
    expect(pickedFiles).toHaveLength(MAX_PICKED_FILES);
    expect(pickedFiles.slice(0, 2)).toEqual(['/f5', `/f${String(MAX_PICKED_FILES)}`]);
    expect(pickedFiles).not.toContain('/f0');
  });
});

describe('HttpEngine.curl', () => {
  it('builds the resolved request as curl', async () => {
    const storage = new InMemoryStorage();
    await storage.workspace.saveProject(
      makeProject({ id: 'p1', variables: [variable('t', 'tok')] }),
    );
    const engine = new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      fetch,
      emptyJar,
      unusedOAuth,
    );
    const out = await engine.curl({
      projectId: 'p1',
      request: makeRequest({
        method: 'POST',
        url: 'http://a.test/x',
        auth: { type: 'bearer', token: '{{t}}' },
        body: { type: 'json', text: '{"a":1}' },
      }),
    });
    expect(out).toBe(
      [
        `curl --globoff`,
        `-X 'POST'`,
        `'http://a.test/x'`,
        `-H 'Authorization: Bearer tok'`,
        `-H 'Content-Type: application/json'`,
        `--data-raw '{"a":1}'`,
      ].join(' \\\n  '),
    );
  });
});
