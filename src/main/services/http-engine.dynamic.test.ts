/** Dynamic variables in HttpEngine: generated values and values from other responses. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../test/support/builders';
import { emptyJar, RecordingTelemetry, unusedOAuth } from '../../../test/support/fakes';
import { InMemoryStorage } from '../../../test/support/in-memory-storage';
import type {
  HistoryEntry,
  RequestDefinition,
  ResponseSource,
  Variable,
  VariableSource,
} from '../../shared/models';
import { parseTag } from '../../shared/inline';
import { extractValue, HttpEngine } from './http-engine';
import { VariableResolver } from './variable-resolver';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const fromResponse = (patch: Partial<ResponseSource> = {}): ResponseSource => ({
  kind: 'response',
  requestId: 'src',
  from: 'body',
  path: '$.token',
  policy: 'always',
  maxAge: 5,
  maxAgeUnit: 'minutes',
  ...patch,
});
const dynamic = (key: string, source: VariableSource, extra: Partial<Variable> = {}) =>
  variable(key, '', { source, ...extra });

describe('HttpEngine dynamic variables', () => {
  let storage: InMemoryStorage;
  let calls: { url: string; headers: Headers; signal: AbortSignal | undefined }[];
  /** Responses by URL path; a function can hold the response back. */
  let routes: Record<string, () => Response | Promise<Response>>;
  let tokenCount: number;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push({
      url: url.href,
      headers: new Headers(init?.headers),
      signal: init?.signal ?? undefined,
    });
    const route = routes[url.pathname];
    return route ? route() : new Response('echo', { status: 200 });
  };
  const engine = () =>
    new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      fetchImpl,
      emptyJar,
      unusedOAuth,
    );
  const source = makeRequest({ id: 'src', name: 'Create User', url: 'http://api.test/token' });
  const send = (e: HttpEngine, request: RequestDefinition, sendId = 's1') =>
    e.send({ sendId, projectId: 'p1', request });
  const saveProject = (variables: Variable[], items = [source]) =>
    storage.workspace.saveProject(makeProject({ id: 'p1', variables, items }));
  const tokenCalls = () => calls.filter((c) => c.url.endsWith('/token')).length;

  beforeEach(() => {
    storage = new InMemoryStorage();
    calls = [];
    tokenCount = 0;
    routes = {
      '/token': () =>
        Response.json({ token: `t${++tokenCount}`, list: [1, 2] }, { headers: { 'X-Id': 'h1' } }),
    };
  });

  describe('generated', () => {
    it('uses one value per send for every reference, and a fresh one each send', async () => {
      await saveProject([dynamic('id', { kind: 'generated', generator: 'uuid' })]);
      const e = engine();
      const request = makeRequest({
        url: 'http://a.test/{{id}}',
        headers: [{ key: 'X-Id', value: '{{id}}', enabled: true }],
      });
      await send(e, request);
      await send(e, request);
      const [first, second] = calls;
      const id = first?.url.split('/').at(-1) ?? '';
      expect(id).toMatch(UUID);
      expect(first?.headers.get('x-id')).toBe(id);
      expect(second?.url).not.toBe(first?.url);
    });

    it('reaches dynamic variables through static ones', async () => {
      await saveProject([
        variable('auth', 'n={{n}}'),
        dynamic('n', { kind: 'generated', generator: 'integer', min: 7, max: 7 }),
      ]);
      await send(engine(), makeRequest({ url: 'http://a.test/{{auth}}' }));
      expect(calls[0]?.url).toBe('http://a.test/n=7');
    });
  });

  describe('from response', () => {
    it('sends the source request (recorded in its history) and takes the JSONPath value', async () => {
      await saveProject([dynamic('token', fromResponse())]);
      const e = engine();
      const result = await send(e, makeRequest({ url: 'http://a.test/{{token}}/{{token}}' }));
      expect(result.status).toBe(200);
      expect(calls.map((c) => c.url)).toEqual(['http://api.test/token', 'http://a.test/t1/t1']);
      await e.historyWritten();
      expect(await storage.history.listHistory('src')).toHaveLength(1);

      await send(e, makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(calls.at(-1)?.url).toBe('http://a.test/t2'); // "always" sends every time.
    });

    it('takes a header by name (any case)', async () => {
      await saveProject([dynamic('id', fromResponse({ from: 'header', path: 'x-id' }))]);
      await send(engine(), makeRequest({ url: 'http://a.test/{{id}}' }));
      expect(calls.at(-1)?.url).toBe('http://a.test/h1');
    });

    it('"when expired" reuses a fresh last response and sends again once it is too old', async () => {
      await saveProject([dynamic('token', fromResponse({ policy: 'expired', maxAge: 1 }))]);
      const e = engine();
      const request = makeRequest({ url: 'http://a.test/{{token}}' });
      await send(e, request);
      await send(e, request);
      expect(tokenCalls()).toBe(1);
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');

      await saveProject([
        dynamic('token', fromResponse({ policy: 'expired', maxAge: 0, maxAgeUnit: 'seconds' })),
      ]);
      await send(e, request);
      expect(tokenCalls()).toBe(2);
      expect(calls.at(-1)?.url).toBe('http://a.test/t2');
    });

    it('"never" sends once when there is no response yet, then always reuses it', async () => {
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))]);
      const e = engine();
      const request = makeRequest({ url: 'http://a.test/{{token}}' });
      await send(e, request);
      await send(e, request);
      expect(tokenCalls()).toBe(1);
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');
    });

    it('behaves like "always" when history is off', async () => {
      await storage.settings.updateSettings({ saveHistory: false });
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))]);
      const e = engine();
      const request = makeRequest({ url: 'http://a.test/{{token}}' });
      await send(e, request);
      await send(e, request);
      expect(tokenCalls()).toBe(2);
    });

    it('sends a source request once per send, even for several variables', async () => {
      await saveProject([
        dynamic('a', fromResponse()),
        dynamic('b', fromResponse({ path: '$.list[-1]' })),
      ]);
      await send(engine(), makeRequest({ url: 'http://a.test/{{a}}/{{b}}' }));
      expect(tokenCalls()).toBe(1);
      expect(calls.at(-1)?.url).toBe('http://a.test/t1/2');
    });

    it('sends the source with its own (dynamic) variables, recursively', async () => {
      const login = makeRequest({ id: 'login', url: 'http://api.test/token' });
      const me = makeRequest({ id: 'me', url: 'http://api.test/me/{{token}}' });
      routes['/me/t1'] = () => Response.json({ name: 'Ada' });
      await saveProject(
        [
          dynamic('token', fromResponse({ requestId: 'login' })),
          dynamic('name', fromResponse({ requestId: 'me', path: '$.name' })),
        ],
        [login, me],
      );
      await send(engine(), makeRequest({ url: 'http://a.test/{{name}}' }));
      expect(calls.map((c) => c.url)).toEqual([
        'http://api.test/token',
        'http://api.test/me/t1',
        'http://a.test/Ada',
      ]);
    });

    it('lets global environment variables use requests of any project', async () => {
      await storage.workspace.saveProject(makeProject({ id: 'other', items: [source] }));
      await saveProject([], []);
      const env = makeEnvironment({ variables: [dynamic('token', fromResponse())] });
      await storage.environments.saveEnvironment(env);
      await storage.settings.updateSettings({ activeEnvironmentId: env.id });
      await send(engine(), makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');
    });

    it('limits project variables to requests of their project', async () => {
      await storage.workspace.saveProject(makeProject({ id: 'other', items: [source] }));
      await saveProject([dynamic('token', fromResponse())], []);
      const result = await send(engine(), makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(result.error).toBe('Variable {{token}}: the source request no longer exists');
      expect(calls).toEqual([]);
    });

    it('never resolves variables inside a response value', async () => {
      routes['/token'] = () => Response.json({ token: '{{secret}}' });
      await saveProject([dynamic('token', fromResponse()), variable('secret', 'shh')]);
      await send(engine(), makeRequest({ url: 'http://a.test/?q={{token}}' }));
      expect(calls.at(-1)?.url).toBe('http://a.test/?q={{secret}}');
    });

    it.each([
      [
        'no request is picked',
        fromResponse({ requestId: '' }),
        'Variable {{token}}: pick a source request',
      ],
      [
        'the JSONPath matches nothing',
        fromResponse({ path: '$.missing' }),
        'Variable {{token}}: JSONPath $.missing matched nothing',
      ],
      [
        'the header is missing',
        fromResponse({ from: 'header', path: 'X-Nope' }),
        'Variable {{token}}: the response has no header "X-Nope"',
      ],
      [
        'the JSONPath is invalid',
        fromResponse({ path: 'token' }),
        'Variable {{token}}: JSONPath must start with $',
      ],
    ])('fails the send naming the variable when %s', async (_, src, message) => {
      await saveProject([dynamic('token', src)]);
      const result = await send(engine(), makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(result).toMatchObject({ status: 0, error: message });
      expect(calls.filter((c) => c.url.startsWith('http://a.test'))).toEqual([]);
    });

    it('fails when the source response is not 2xx or the source send fails', async () => {
      routes['/token'] = () => new Response('no', { status: 401, statusText: 'Unauthorized' });
      await saveProject([dynamic('token', fromResponse())]);
      const e = engine();
      const request = makeRequest({ url: 'http://a.test/{{token}}' });
      expect((await send(e, request)).error).toBe(
        'Variable {{token}}: request "Create User" returned 401 Unauthorized',
      );
      routes['/token'] = () => Promise.reject(new Error('refused'));
      expect((await send(e, request)).error).toBe(
        'Variable {{token}}: request "Create User" failed: refused',
      );
    });

    it('fails when the body is not JSON', async () => {
      routes['/token'] = () => new Response('plain');
      await saveProject([dynamic('token', fromResponse())]);
      const result = await send(engine(), makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(result.error).toBe('Variable {{token}}: the response body is not JSON');
    });

    it('detects cycles', async () => {
      const a = makeRequest({ id: 'a', name: 'A', url: 'http://api.test/a/{{fromB}}' });
      const b = makeRequest({ id: 'b', name: 'B', url: 'http://api.test/b/{{fromA}}' });
      await saveProject(
        [
          dynamic('fromA', fromResponse({ requestId: 'a' })),
          dynamic('fromB', fromResponse({ requestId: 'b' })),
        ],
        [a, b],
      );
      const result = await engine().send({ sendId: 's', projectId: 'p1', request: a });
      expect(result.error).toBe(
        'Variable {{fromB}}: request "B" failed: Variable {{fromA}}: circular dependency on request "A"',
      );
      expect(calls).toEqual([]);
    });

    it('caps the nesting depth', async () => {
      const chain = Array.from({ length: 8 }, (_, i) =>
        makeRequest({ id: `r${i}`, name: `R${i}`, url: `http://api.test/${i}/{{v${i + 1}}}` }),
      );
      const variables = chain.map((_, i) => dynamic(`v${i}`, fromResponse({ requestId: `r${i}` })));
      await saveProject(variables, chain);
      const result = await send(engine(), makeRequest({ url: 'http://a.test/{{v0}}' }));
      expect(result.error).toContain('source requests are nested more than 5 deep');
      expect(calls).toEqual([]);
    });

    it('cancelling the outer send cancels the source send', async () => {
      let started!: () => void;
      const startedP = new Promise<void>((r) => (started = r));
      routes['/token'] = () => {
        started();
        const signal = calls.at(-1)?.signal;
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
      };
      await saveProject([dynamic('token', fromResponse())]);
      const e = engine();
      const pending = send(e, makeRequest({ url: 'http://a.test/{{token}}' }));
      await startedP;
      e.cancel('s1');
      const result = await pending;
      expect(result.error).toBe('Request cancelled');
      expect(calls[0]?.signal?.aborted).toBe(true);
      expect(calls).toHaveLength(1);
      await e.historyWritten();
      expect(await storage.history.listHistory('src')).toEqual([]);
    });
  });

  describe('from response: edge cases', () => {
    const entry = (patch: Partial<HistoryEntry> = {}): HistoryEntry => ({
      id: `h${String(Math.random()).slice(2)}`,
      timestamp: new Date().toISOString(),
      method: 'GET',
      url: 'http://api.test/token',
      status: 200,
      statusText: 'OK',
      headers: [['x-id', 'old']],
      contentType: 'application/json',
      bodyText: '{"token":"old"}',
      sizeBytes: 15,
      timeMs: 1,
      truncated: false,
      ...patch,
    });
    const request = makeRequest({ url: 'http://a.test/{{token}}' });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('"when expired" reuses a response younger than the max age and sends at exactly it', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-06-01T12:00:00.000Z'));
      await saveProject([
        dynamic('token', fromResponse({ policy: 'expired', maxAge: 60, maxAgeUnit: 'seconds' })),
      ]);
      await storage.history.addHistory('src', entry({ timestamp: '2026-06-01T11:59:00.001Z' }));
      const e = engine();
      await send(e, request);
      expect(calls.at(-1)?.url).toBe('http://a.test/old');
      expect(tokenCalls()).toBe(0);

      vi.setSystemTime(new Date('2026-06-01T12:00:00.001Z')); // exactly 60 s old
      await send(e, request);
      expect(tokenCalls()).toBe(1);
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');
    });

    it.each([
      ['a non-2xx', entry({ status: 500, statusText: 'Server Error' })],
      ['a failed', entry({ status: 0, error: 'refused' })],
      ['a truncated', entry({ truncated: true, bodyText: '{"tok' })],
    ])('"never" sends again instead of reusing %s last response', async (_, last) => {
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))]);
      await storage.history.addHistory('src', last);
      await send(engine(), request);
      expect(tokenCalls()).toBe(1);
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');
    });

    it('"never" sends for Set-Cookie, which history never keeps', async () => {
      routes['/token'] = () => new Response('{}', { headers: { 'Set-Cookie': 'sid=abc' } });
      await saveProject([
        dynamic('token', fromResponse({ policy: 'never', from: 'header', path: 'Set-Cookie' })),
      ]);
      await storage.history.addHistory('src', entry());
      await send(engine(), request);
      expect(calls.map((c) => c.url)).toEqual(['http://api.test/token', 'http://a.test/sid=abc']);
    });

    it('takes a repeated header as the combined value', async () => {
      routes['/token'] = () => {
        const headers = new Headers();
        headers.append('X-Id', 'one');
        headers.append('X-Id', 'two');
        return new Response('{}', { headers });
      };
      await saveProject([dynamic('token', fromResponse({ from: 'header', path: ' X-ID ' }))]);
      await send(engine(), request);
      expect(calls.at(-1)?.url).toBe('http://a.test/one,%20two');
    });

    it('uses null, false, 0 and "" from the body as values', async () => {
      routes['/token'] = () => Response.json({ n: null, f: false, z: 0, e: '' });
      await saveProject([
        dynamic('n', fromResponse({ path: '$.n' })),
        dynamic('f', fromResponse({ path: '$.f' })),
        dynamic('z', fromResponse({ path: '$.z' })),
        dynamic('e', fromResponse({ path: '$.e' })),
      ]);
      const result = await send(
        engine(),
        makeRequest({ url: 'http://a.test/{{n}}/{{f}}/{{z}}/[{{e}}]' }),
      );
      expect(result.unresolved).toEqual([]);
      expect(calls.at(-1)?.url).toBe('http://a.test/null/false/0/[]');
      expect(tokenCalls()).toBe(1);
    });

    it('fails when the source request was deleted; Copy as cURL leaves {{name}}', async () => {
      await saveProject([dynamic('token', fromResponse({ requestId: 'gone' }))]);
      const e = engine();
      expect((await send(e, request)).error).toBe(
        'Variable {{token}}: the source request no longer exists',
      );
      const query = makeRequest({ url: 'http://a.test/?t={{token}}' });
      expect(await e.curl({ projectId: 'p1', request: query })).toContain(
        "'http://a.test/?t={{token}}'",
      );
      expect(calls).toEqual([]);
    });

    it('Copy as cURL ignores a non-2xx last response and never sends', async () => {
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))]);
      await storage.history.addHistory('src', entry({ status: 404, statusText: 'Not Found' }));
      const query = makeRequest({ url: 'http://a.test/?t={{token}}' });
      expect(await engine().curl({ projectId: 'p1', request: query })).toContain(
        "'http://a.test/?t={{token}}'",
      );
      expect(calls).toEqual([]);
    });

    it('detects a request that uses a value from its own response', async () => {
      const self = makeRequest({ id: 'src', name: 'Self', url: 'http://api.test/token/{{token}}' });
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))], [self]);
      const result = await engine().send({ sendId: 's', projectId: 'p1', request: self });
      expect(result.error).toBe('Variable {{token}}: circular dependency on request "Self"');
      expect(calls).toEqual([]);
    });

    it('allows exactly 5 nested source requests and rejects a 6th', async () => {
      const build = async (levels: number) => {
        const chain = Array.from({ length: levels }, (_, i) =>
          makeRequest({
            id: `r${i}`,
            name: `R${i}`,
            url: i === levels - 1 ? 'http://api.test/token' : `http://api.test/${i}/{{v${i + 1}}}`,
          }),
        );
        routes = { ...routes };
        for (let i = 0; i < levels - 1; i++) {
          routes[`/${i}/t1`] = () => Response.json({ token: 't1' });
        }
        const variables = chain.map((_, i) =>
          dynamic(`v${i}`, fromResponse({ requestId: `r${i}` })),
        );
        await saveProject(variables, chain);
        tokenCount = 0;
        calls = [];
        return send(engine(), makeRequest({ url: 'http://a.test/{{v0}}' }));
      };
      expect((await build(5)).error).toBeUndefined();
      expect(calls.at(-1)?.url).toBe('http://a.test/t1');
      const six = await build(6);
      expect(six.error).toContain('source requests are nested more than 5 deep');
      expect(calls).toEqual([]);
    });

    it('sends a source used at two levels of nesting only once per send', async () => {
      const login = makeRequest({ id: 'login', url: 'http://api.test/token' });
      const me = makeRequest({ id: 'me', url: 'http://api.test/me/{{token}}' });
      routes['/me/t1'] = () => Response.json({ name: 'Ada' });
      await saveProject(
        [
          dynamic('token', fromResponse({ requestId: 'login' })),
          dynamic('name', fromResponse({ requestId: 'me', path: '$.name' })),
        ],
        [login, me],
      );
      await send(engine(), makeRequest({ url: 'http://a.test/{{token}}/{{name}}' }));
      expect(calls.map((c) => c.url)).toEqual([
        'http://api.test/token',
        'http://api.test/me/t1',
        'http://a.test/t1/Ada',
      ]);
    });

    it('names the variable when a generated value cannot be made', async () => {
      await saveProject([
        dynamic('when', {
          kind: 'generated',
          generator: 'datetime',
          offset: 1e12,
          offsetUnit: 'days',
        }),
      ]);
      const e = engine();
      const args = { projectId: 'p1', request: makeRequest({ url: 'http://a.test/{{when}}' }) };
      expect((await send(e, args.request)).error).toBe(
        'Variable {{when}}: the date offset is out of range',
      );
      await expect(e.curl(args)).rejects.toThrow('Variable {{when}}');
      expect(calls).toEqual([]);
    });

    it('send with curl returns no command when resolution fails', async () => {
      await saveProject([dynamic('token', fromResponse({ requestId: '' }))]);
      const result = await engine().send({ sendId: 's', projectId: 'p1', request, withCurl: true });
      expect(result.curl).toBeUndefined();
      expect(result.error).toBe('Variable {{token}}: pick a source request');
    });

    it('testVariable reports a cycle through the tested variable', async () => {
      const self = makeRequest({ id: 'src', name: 'Self', url: 'http://api.test/{{token}}' });
      await saveProject([dynamic('token', fromResponse())], [self]);
      await expect(engine().testVariable('p1', dynamic('token', fromResponse()))).rejects.toThrow(
        'circular dependency on request "Self"',
      );
    });
  });

  describe('review fixes', () => {
    const useEnv = async (id: string | null) => {
      if (id) await storage.environments.saveEnvironment(makeEnvironment({ id }));
      await storage.settings.updateSettings({ activeEnvironmentId: id });
    };

    it('reuses a last response only under the environment it was sent with', async () => {
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))]);
      const e = engine();
      const request = makeRequest({ url: 'http://a.test/?t={{token}}' });
      const args = { projectId: 'p1', request };
      await useEnv('prod');
      await send(e, request);
      await e.historyWritten();
      const [entry] = await storage.history.listHistory('src');
      expect((await storage.history.getHistoryEntry('src', entry?.id ?? ''))?.environmentId).toBe(
        'prod',
      );

      await useEnv('staging');
      expect(await e.curl(args)).toContain('t={{token}}'); // Preview: prod's token is not used.
      await send(e, request);
      expect(tokenCalls()).toBe(2);
      expect(calls.at(-1)?.url).toBe('http://a.test/?t=t2');

      await useEnv(null);
      await send(e, request); // Recorded under staging: not reused without an environment.
      expect(tokenCalls()).toBe(3);
      await send(e, request); // Recorded with no environment: reused.
      expect(tokenCalls()).toBe(3);
      expect(await e.curl(args)).toContain('t=t3');
    });

    it('returns OAuth tokens a source send refreshed, from send and Test', async () => {
      const refreshed = { accessToken: 'new', refreshToken: 'r2', expiresAt: 9e12 };
      const login = makeRequest({
        id: 'src',
        url: 'http://api.test/token',
        auth: {
          type: 'oauth2',
          grantType: 'client_credentials',
          accessTokenUrl: 'http://id.test/token',
          authUrl: '',
          clientId: 'c',
          clientSecret: '',
          scope: '',
          redirectUri: '',
          clientAuth: 'body',
          accessToken: 'old',
          refreshToken: 'r1',
          expiresAt: 1,
          headerPrefix: 'Bearer',
        },
      });
      await saveProject([dynamic('token', fromResponse())], [login]);
      const e = new HttpEngine(
        new VariableResolver(),
        storage,
        new RecordingTelemetry(),
        fetchImpl,
        emptyJar,
        {
          refresh: () => Promise.resolve(refreshed),
        },
      );
      const result = await send(e, makeRequest({ url: 'http://a.test/{{token}}' }));
      expect(result.tokens).toBeUndefined();
      expect(result.sourceTokens).toEqual([
        { projectId: 'p1', requestId: 'src', tokens: refreshed },
      ]);
      expect(calls.at(-2)?.headers.get('authorization')).toBe('Bearer new');
      const tested = await e.testVariable('p1', dynamic('token', fromResponse()));
      expect(tested).toEqual({
        value: 't2',
        sourceTokens: [{ projectId: 'p1', requestId: 'src', tokens: refreshed }],
      });
    });

    it('still sends when the request cannot be written as curl, and says why', async () => {
      await saveProject([]);
      const result = await engine().send({
        sendId: 's',
        projectId: 'p1',
        request: makeRequest({
          method: 'POST',
          url: 'http://a.test/',
          body: {
            type: 'multipart',
            fields: [{ key: 'a=b', value: 'x', enabled: true, kind: 'text' }],
          },
        }),
        withCurl: true,
      });
      expect(result.status).toBe(200);
      expect(result.curl).toBeUndefined();
      expect(result.curlError).toContain("can't be expressed in curl");
      expect(calls).toHaveLength(1);
    });

    it('lets a request use a value from its own last response', async () => {
      const self = makeRequest({
        id: 'src',
        name: 'Self',
        url: 'http://api.test/token?t={{token}}',
      });
      await saveProject([dynamic('token', fromResponse({ policy: 'never' }))], [self]);
      await storage.history.addHistory('src', {
        id: 'h1',
        timestamp: new Date().toISOString(),
        method: 'GET',
        url: '',
        status: 200,
        statusText: 'OK',
        headers: [],
        contentType: 'application/json',
        bodyText: '{"token":"old"}',
        sizeBytes: 15,
        timeMs: 1,
        truncated: false,
      });
      const result = await engine().send({ sendId: 's', projectId: 'p1', request: self });
      expect(result.error).toBeUndefined();
      expect(calls.map((c) => c.url)).toEqual(['http://api.test/token?t=old']);
    });

    it('reuses a source sent in this send for every variable, whatever its policy', async () => {
      await saveProject([
        dynamic('a', fromResponse({ policy: 'always' })),
        dynamic('b', fromResponse({ policy: 'never' })),
      ]);
      const e = engine();
      await send(e, makeRequest({ url: 'http://a.test/{{a}}' })); // History now holds t1.
      await send(e, makeRequest({ url: 'http://a.test/{{a}}/{{b}}' }));
      expect(tokenCalls()).toBe(2);
      expect(calls.at(-1)?.url).toBe('http://a.test/t2/t2');
    });

    it('allows the same nesting depth from Test as from a send', async () => {
      const levels = (n: number) =>
        Array.from({ length: n }, (_, i) =>
          makeRequest({
            id: `r${i}`,
            url: i === n - 1 ? 'http://api.test/token' : `http://api.test/token?n={{v${i + 1}}}`,
          }),
        );
      const variables = (n: number) =>
        Array.from({ length: n }, (_, i) => dynamic(`v${i}`, fromResponse({ requestId: `r${i}` })));
      const e = engine();
      await saveProject(variables(5), levels(5));
      expect(
        (await e.testVariable('p1', dynamic('v0', fromResponse({ requestId: 'r0' })))).value,
      ).toMatch(/^t/);
      await saveProject(variables(6), levels(6));
      await expect(
        e.testVariable('p1', dynamic('v0', fromResponse({ requestId: 'r0' }))),
      ).rejects.toThrow('nested more than 5 deep');
      const result = await send(e, makeRequest({ url: 'http://a.test/{{v0}}' }));
      expect(result.error).toContain('nested more than 5 deep');
    });

    it('does not send a source that only an OAuth login would use', async () => {
      await saveProject([dynamic('scope', fromResponse())]);
      const request = makeRequest({
        url: 'http://a.test/',
        auth: {
          type: 'oauth2',
          grantType: 'authorization_code',
          accessTokenUrl: 'http://id.test/token',
          authUrl: 'http://id.test/auth?x={{scope}}',
          clientId: 'c',
          clientSecret: '',
          scope: '{{scope}}',
          redirectUri: '',
          clientAuth: 'body',
          accessToken: 'at',
          refreshToken: '',
          expiresAt: null,
          headerPrefix: 'Bearer',
        },
      });
      const result = await send(engine(), request);
      expect(calls.map((c) => c.url)).toEqual(['http://a.test/']);
      expect(result.unresolved).toEqual([]);
    });
  });

  describe('Copy as cURL', () => {
    it('generates fresh values and uses the last known response without sending', async () => {
      await saveProject([
        dynamic('token', fromResponse()),
        dynamic('n', { kind: 'generated', generator: 'integer', min: 3, max: 3 }),
      ]);
      const e = engine();
      const args = {
        projectId: 'p1',
        request: makeRequest({ url: 'http://a.test/?t={{token}}&n={{n}}' }),
      };
      expect(await e.curl(args)).toContain(`'http://a.test/?t={{token}}&n=3'`);
      expect(calls).toEqual([]);

      await send(e, makeRequest({ url: 'http://a.test/{{token}}' }));
      await e.historyWritten();
      const before = calls.length;
      expect(await e.curl(args)).toContain(`'http://a.test/?t=t1&n=3'`);
      expect(calls).toHaveLength(before);
    });

    it('send with curl returns the values that were actually sent', async () => {
      await saveProject([dynamic('id', { kind: 'generated', generator: 'uuid' })]);
      const result = await engine().send({
        sendId: 's',
        projectId: 'p1',
        request: makeRequest({ url: 'http://a.test/{{id}}' }),
        withCurl: true,
      });
      expect(result.curl).toContain(`'${calls[0]?.url ?? 'none'}'`);
    });
  });

  describe('testVariable', () => {
    it('resolves a variable once, or returns a static value as it is', async () => {
      await saveProject([]);
      const e = engine();
      const value = async (...args: Parameters<HttpEngine['testVariable']>) =>
        (await e.testVariable(...args)).value;
      expect(await value('p1', dynamic('x', fromResponse()))).toBe('t1');
      expect(await value(null, dynamic('x', fromResponse()))).toBe('t2');
      expect(await value(null, dynamic('', { kind: 'generated', generator: 'uuid' }))).toMatch(
        UUID,
      );
      expect(await value(null, variable('s', 'plain'))).toBe('plain');
      await expect(
        e.testVariable('p1', dynamic('x', fromResponse({ path: '$.x' }))),
      ).rejects.toThrow('Variable {{x}}: JSONPath $.x matched nothing');
    });
  });
});

describe('HttpEngine inline tags', () => {
  let storage: InMemoryStorage;
  let calls: { url: string; body: string }[];
  const login = makeRequest({ id: 'src', name: 'Create User', url: 'http://api.test/token' });
  const fetchImpl: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : '' });
    return Promise.resolve(Response.json({ token: `t${calls.length}`, tag: '{{$uuid}}' }));
  };
  let e: HttpEngine;
  const send = (request: Partial<RequestDefinition>, withCurl = false) =>
    e.send({ sendId: 's', projectId: 'p1', request: makeRequest(request), withCurl });

  beforeEach(async () => {
    storage = new InMemoryStorage();
    calls = [];
    e = new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      fetchImpl,
      emptyJar,
      unusedOAuth,
    );
    const other = makeRequest({ id: 'other', name: 'Other', url: 'http://api.test/other' });
    await storage.workspace.saveProject(
      makeProject({
        id: 'p1',
        items: [login],
        variables: [variable('viaStatic', 'n={{$integer min:7 max:7}}')],
      }),
    );
    await storage.workspace.saveProject(makeProject({ id: 'p2', items: [other] }));
  });

  it('generates a new value for every occurrence, also inside a static variable', async () => {
    const text = '["{{$uuid}}","{{$uuid}}","{{$guid}}","{{viaStatic}}"]';
    const result = await send(
      { method: 'POST', url: 'http://a.test/', body: { type: 'json', text } },
      true,
    );
    const values = JSON.parse(calls[0]?.body ?? '') as string[];
    expect(values.slice(0, 3).every((v) => UUID.test(v))).toBe(true);
    expect(new Set(values).size).toBe(4);
    expect(values[3]).toBe('n=7');
    expect(result.unresolved).toEqual([]);
    expect(result.curl).toContain(calls[0]?.body); // The values actually sent.
  });

  it('takes a response value (sent once), never resolving tags inside it', async () => {
    const token = '{{$response requestId:src path:%24.token}}';
    await send({
      url: `http://a.test/${token}`,
      params: [{ key: 'q', value: token, enabled: true }],
      headers: [{ key: 'X', value: '{{$response requestId:gone}}', enabled: false }],
    });
    expect(calls.map((c) => c.url)).toEqual(['http://api.test/token', 'http://a.test/t1?q=t1']);
    const text = '{{$response requestId:src path:%24.tag}}';
    await send({ method: 'POST', url: 'http://a.test/', body: { type: 'json', text } });
    expect(calls.at(-1)?.body).toBe('{{$uuid}}');
  });

  it.each([
    ['{{$response}}', 'From response → $: pick a source request'],
    [
      '{{$response requestId:src path:%24.id}}',
      'From response "Create User" → $.id: JSONPath $.id matched nothing',
    ],
    // A request of another project is out of reach.
    ['{{$response requestId:other}}', 'From response → $: the source request no longer exists'],
    [
      '{{$datetime offset:1000000000000 offsetUnit:days}}',
      'Generated Date-time · ISO 8601 +1000000000000d: the date offset is out of range',
    ],
  ])('fails with a readable error: %s', async (tag, error) => {
    expect((await send({ url: `http://a.test/${tag}` })).error).toBe(error);
    expect(calls.some((c) => c.url.startsWith('http://a.test'))).toBe(false);
  });

  it('detects a cycle through inline tags', async () => {
    const url = 'http://a.test/{{$response requestId:loop policy:always}}';
    const loop = makeRequest({ id: 'loop', name: 'Loop', url });
    await storage.workspace.saveProject(makeProject({ id: 'p1', items: [loop] }));
    expect((await send(loop)).error).toContain('circular dependency on request "Loop"');
  });

  it('reports invalid tags as unresolved, and lets a variable with the same name win', async () => {
    const url = 'http://a.test/{{$nope}}';
    expect((await send({ url })).unresolved).toEqual(['$nope']);
    await storage.workspace.saveProject(
      makeProject({ id: 'p1', variables: [variable('$uuid', 'mine')] }),
    );
    await send({ url: 'http://a.test/{{$uuid}}' });
    expect(calls.at(-1)?.url).toBe('http://a.test/mine');
  });

  it('resolves tags in every kind of field, and sends nothing for disabled rows', async () => {
    const seven = '{{$integer min:7 max:7}}';
    const on = { key: `k${seven}`, value: `v${seven}`, enabled: true };
    const off = { ...on, key: 'off', value: '{{$response requestId:src}}', enabled: false };
    const base = { method: 'POST', url: 'http://a.test/', params: [on, off], headers: [on, off] };
    const text = { ...on, kind: 'text' as const };
    const bodies: RequestDefinition['body'][] = [
      { type: 'raw', language: 'text', text: seven },
      { type: 'graphql', query: `{a(b:${seven})}`, variables: `{"c":${seven}}` },
      { type: 'form-urlencoded', fields: [on, off] },
      { type: 'multipart', fields: [text, { ...off, kind: 'text' }] },
    ];
    for (const body of bodies) {
      const auth = { type: 'basic', username: seven, password: `p${seven}` } as const;
      const request = makeRequest({ ...base, body, auth });
      const { request: resolved, unresolved } = await e.resolve({ projectId: 'p1', request });
      expect(unresolved).toEqual([]);
      expect(resolved.auth).toMatchObject({ username: '7', password: 'p7' });
      expect(resolved.params[0]).toMatchObject({ key: 'k7', value: 'v7' });
      expect(resolved.headers[0]).toMatchObject({ key: 'k7', value: 'v7' });
      const enabledOnly = JSON.stringify(resolved.body).replaceAll(off.value, '');
      expect(enabledOnly).toContain('7');
      expect(enabledOnly).not.toContain('{{');
      expect((await send(request)).error).toBeUndefined();
    }
    expect(calls.map((c) => c.url)).toEqual(bodies.map(() => 'http://a.test/?k7=v7'));
  });

  it('sends a source once for a tag, a static variable holding a tag and a variable', async () => {
    const tag = '{{$response requestId:src path:%24.token policy:always}}';
    const source = parseTag(tag.slice(2, -2));
    await storage.workspace.saveProject(
      makeProject({
        id: 'p1',
        items: [login],
        variables: [variable('dyn', '', source ? { source } : {}), variable('static', tag)],
      }),
    );
    const { curl } = await send({ url: `http://a.test/${tag}/{{dyn}}/{{static}}` }, true);
    expect(calls.map((c) => c.url)).toEqual(['http://api.test/token', 'http://a.test/t1/t1/t1']);
    expect(curl).toContain('http://a.test/t1/t1/t1');
  });

  it('never reuses a response from another environment', async () => {
    const url = 'http://a.test/{{$response requestId:src path:%24.token}}';
    await send({ url });
    await e.historyWritten();
    await storage.environments.saveEnvironment(makeEnvironment({ id: 'prod' }));
    await storage.settings.updateSettings({ activeEnvironmentId: 'prod' });
    const curl = await e.curl({ projectId: 'p1', request: makeRequest({ url }) });
    expect(curl).toContain('$response');
    expect(calls).toHaveLength(2);
    await send({ url });
    expect(calls.map((c) => c.url)).toEqual([
      'http://api.test/token',
      'http://a.test/t1',
      'http://api.test/token',
      'http://a.test/t3',
    ]);
  });

  it('cancelling while a tag waits for its source sends nothing more', async () => {
    const e2 = new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      (input, init) => {
        calls.push({ url: input instanceof URL ? input.href : 'other', body: '' });
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
      },
      emptyJar,
      unusedOAuth,
    );
    const request = makeRequest({ url: 'http://a.test/{{$response requestId:src}}' });
    const pending = e2.send({ sendId: 'c', projectId: 'p1', request });
    await expect.poll(() => calls.length).toBe(1);
    e2.cancel('c');
    expect((await pending).error).toBe('Request cancelled');
    expect(calls.map((c) => c.url)).toEqual(['http://api.test/token']);
  });

  it('Copy as cURL never sends: it uses the last response, else leaves the tag', async () => {
    const url =
      'http://a.test/?n={{$integer min:3 max:3}}&t={{$response requestId:src path:%24.token}}';
    const args = { projectId: 'p1', request: makeRequest({ url }) };
    expect(await e.curl(args)).toContain('n=3&t={{$response');
    expect(calls).toEqual([]);
    await send({ url });
    await e.historyWritten();
    expect(await e.curl(args)).toContain('n=3&t=t1');
    expect(calls).toHaveLength(2);
    const bad = makeRequest({ url: 'http://{{$response requestId:src path:%24.x}}' });
    await expect(e.curl({ projectId: 'p1', request: bad })).rejects.toThrow(
      'Invalid URL: http://{{Response ⇒ another request → $.x}}',
    );
  });
});

describe('extractValue', () => {
  const response = {
    status: 200,
    statusText: 'OK',
    headers: [],
    bodyText: '{"a":{"b":[1,{"c":true}]}}',
  };
  it('turns non-strings into JSON and uses the first match', () => {
    expect(extractValue(response, fromResponse({ path: '$.a.b' }))).toBe('[1,{"c":true}]');
    expect(extractValue(response, fromResponse({ path: '$..c' }))).toBe('true');
    expect(extractValue(response, fromResponse({ path: '' }))).toBe(response.bodyText);
  });
});
