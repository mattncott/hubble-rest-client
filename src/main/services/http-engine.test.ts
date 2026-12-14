import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../test/support/builders';
import { RecordingTelemetry } from '../../../test/support/fakes';
import { InMemoryStorage } from '../../../test/support/in-memory-storage';
import { MAX_RESPONSE_BYTES } from '../../shared/constants';
import type { KeyValue, RequestDefinition } from '../../shared/models';
import { buildFetchInit, HttpEngine } from './http-engine';
import { VariableResolver } from './variable-resolver';

const row = (key: string, value: string, enabled = true): KeyValue => ({ key, value, enabled });

describe('buildFetchInit', () => {
  const build = (patch: Partial<RequestDefinition>) => buildFetchInit(makeRequest(patch));
  const headersOf = (patch: Partial<RequestDefinition>) =>
    Object.fromEntries((build(patch).init.headers as Headers).entries());

  it('upper-cases the method, adds http:// when the scheme is missing and appends params', () => {
    const { url, init } = build({
      method: 'patch',
      url: '  localhost:8080/a ',
      params: [row('q', '1'), row('off', '2', false)],
    });
    expect(init.method).toBe('PATCH');
    expect(url.href).toBe('http://localhost:8080/a?q=1');
    expect(init.redirect).toBe('follow');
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
    expect((init.headers as Headers).get('content-type')).toBe('application/json');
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
    expect((init.headers as Headers).get('content-type')).toBe('application/x-www-form-urlencoded');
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
});

describe('HttpEngine.send', () => {
  let storage: InMemoryStorage;
  let telemetry: RecordingTelemetry;
  let calls: { url: string; init: RequestInit }[];

  const engineWith = (fetchImpl: typeof fetch) =>
    new HttpEngine(new VariableResolver(), storage, telemetry, fetchImpl);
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
});
