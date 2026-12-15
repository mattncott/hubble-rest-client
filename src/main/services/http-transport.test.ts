import { EventEmitter, getEventListeners } from 'node:events';
import * as http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestServer, type EchoBody, type TestServer } from '../../../test/support/test-server';
import { MAX_RESPONSE_BYTES } from '../../shared/constants';
import { makeRequest } from '../../../test/support/builders';
import { emptyJar, RecordingTelemetry, unusedOAuth } from '../../../test/support/fakes';
import { InMemoryStorage } from '../../../test/support/in-memory-storage';
import { HttpEngine } from './http-engine';
import {
  nodeHttpFetch,
  type CookieHooks,
  type Transport,
  type TransportResponse,
} from './http-transport';
import { VariableResolver } from './variable-resolver';

// The real `request`, wrapped so a test can make one call fail with a given network error code.
vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof http>();
  return { ...actual, request: vi.fn(actual.request) };
});

/** A request that fails with `error` once it is sent, like a DNS or socket failure. */
function failingRequest(error: Error) {
  return (): http.ClientRequest => {
    const req = Object.assign(new EventEmitter(), {
      end: () => {
        setImmediate(() => req.emit('error', error));
      },
      destroy: () => undefined,
    });
    return req as unknown as http.ClientRequest;
  };
}

const networkError = (code: string, message = `${code} failure`) =>
  Object.assign(new Error(message), { code });

async function bodyText(res: TransportResponse): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of res.body ?? []) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function echoOf(res: TransportResponse): Promise<EchoBody> {
  return JSON.parse(await bodyText(res)) as EchoBody;
}

let server: TestServer;
let other: TestServer; // A second origin, for cross-origin redirects.

beforeAll(async () => {
  [server, other] = await Promise.all([startTestServer(), startTestServer()]);
});
afterAll(async () => {
  await Promise.all([server.close(), other.close()]);
});

const at = (path: string) => new URL(path, server.url);
const redirect = (status: number, to: string) =>
  at(`/redirect/${status}?to=${encodeURIComponent(to)}`);

describe('nodeHttpFetch: redirects', () => {
  it.each([301, 302, 303, 307, 308])('follows a %i to a relative Location', async (status) => {
    const res = await nodeHttpFetch(redirect(status, '/echo?hop=1'), {});
    expect(res.status).toBe(200);
    expect((await echoOf(res)).url).toBe('/echo?hop=1');
  });

  it('303 turns a POST into a GET and drops the body and its headers', async () => {
    const res = await nodeHttpFetch(redirect(303, '/echo'), {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'content-type': 'application/json', 'x-keep': 'yes' },
    });
    const echo = await echoOf(res);
    expect(echo).toMatchObject({ method: 'GET', body: '' });
    expect(echo.headers['content-type']).toBeUndefined();
    expect(echo.headers['content-length']).toBeUndefined();
    expect(echo.headers['x-keep']).toBe('yes');
  });

  it('303 turns a PUT into a GET but keeps a HEAD', async () => {
    const put = await nodeHttpFetch(redirect(303, '/echo'), { method: 'PUT', body: 'x' });
    expect(put.headers.get('x-method')).toBe('GET');
    const head = await nodeHttpFetch(redirect(303, '/echo'), { method: 'head' });
    expect(head.headers.get('x-method')).toBe('HEAD');
  });

  it.each([301, 302])('%i turns a POST into a GET', async (status) => {
    const res = await nodeHttpFetch(redirect(status, '/echo'), { method: 'POST', body: 'x' });
    expect(await echoOf(res)).toMatchObject({ method: 'GET', body: '' });
  });

  it('301 keeps any other method with its body', async () => {
    const res = await nodeHttpFetch(redirect(301, '/echo'), { method: 'PUT', body: 'kept' });
    expect(await echoOf(res)).toMatchObject({ method: 'PUT', body: 'kept' });
  });

  it.each([307, 308])('%i keeps a POST and its body', async (status) => {
    const res = await nodeHttpFetch(redirect(status, '/echo'), { method: 'POST', body: 'kept' });
    expect(await echoOf(res)).toMatchObject({ method: 'POST', body: 'kept' });
  });

  it('keeps Authorization and Cookie on a same-origin redirect', async () => {
    const res = await nodeHttpFetch(redirect(302, '/echo'), {
      headers: { authorization: 'Bearer t', cookie: 'a=1' },
    });
    expect((await echoOf(res)).headers).toMatchObject({ authorization: 'Bearer t', cookie: 'a=1' });
  });

  it('drops Authorization, Cookie and Host on a cross-origin redirect', async () => {
    const res = await nodeHttpFetch(redirect(302, `${other.url}/echo`), {
      headers: {
        authorization: 'Bearer t',
        'proxy-authorization': 'Basic x',
        cookie: 'a=1',
        host: 'custom.example',
        'x-keep': 'yes',
      },
    });
    const { headers } = await echoOf(res);
    expect(headers.authorization).toBeUndefined();
    expect(headers['proxy-authorization']).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers.host).toBe(new URL(other.url).host);
    expect(headers['x-keep']).toBe('yes');
  });

  it('gives up after 20 redirects', async () => {
    await expect(nodeHttpFetch(at('/loop'), {})).rejects.toThrow(
      'Too many redirects (more than 20)',
    );
  });

  it('refuses a redirect to another protocol', async () => {
    await expect(nodeHttpFetch(redirect(302, 'ftp://files.test/a'), {})).rejects.toThrow(
      'Redirect to an unsupported protocol: ftp:',
    );
  });

  it('returns a redirect status without a Location as it is', async () => {
    const res = await nodeHttpFetch(at('/redirect/302'), {});
    expect(res.status).toBe(302);
  });
});

describe('nodeHttpFetch: response bodies', () => {
  it.each(['gzip', 'x-gzip', 'deflate', 'br'])('decodes %s', async (encoding) => {
    const res = await nodeHttpFetch(at(`/encoded/${encoding}`), {});
    expect(res.headers.get('content-encoding')).toBe(encoding);
    expect(JSON.parse(await bodyText(res))).toEqual({ encoded: encoding });
  });

  it('leaves an unknown encoding alone', async () => {
    const res = await nodeHttpFetch(at('/encoded/zstd'), {});
    expect(res.headers.get('content-encoding')).toBe('zstd');
    expect(await bodyText(res)).toBe('{"encoded":"zstd"}');
  });

  it.each([
    ['HEAD', '/encoded/gzip'],
    ['GET', '/encoded/gzip?status=204'],
    ['GET', '/encoded/gzip?status=304'],
  ])('%s %s with content-encoding gzip has an empty body and no error', async (method, path) => {
    const res = await nodeHttpFetch(at(path), { method });
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(await bodyText(res)).toBe('');
  });

  it('returns any status, even 600', async () => {
    const res = await nodeHttpFetch(at('/status/600'), {});
    expect(res.status).toBe(600);
    expect(await bodyText(res)).toBe('status 600');
  });
});

describe('nodeHttpFetch: request headers', () => {
  it('sends Host and custom headers exactly as given, and sets Content-Length', async () => {
    const res = await nodeHttpFetch(at('/echo'), {
      method: 'POST',
      headers: { Host: 'custom.example:8443', 'X-Custom': 'Exact Value; a=1' },
      body: 'héllo',
    });
    const echo = await echoOf(res);
    expect(echo.headers).toMatchObject({
      host: 'custom.example:8443',
      'x-custom': 'Exact Value; a=1',
      'content-length': '6', // Bytes, not characters.
    });
    expect(echo.body).toBe('héllo');
  });

  it('adds Accept, Accept-Encoding and User-Agent when missing', async () => {
    const { headers } = await echoOf(await nodeHttpFetch(at('/echo'), {}));
    expect(headers).toMatchObject({
      accept: '*/*',
      'accept-encoding': 'gzip, deflate, br',
      'user-agent': 'hubble-rest-client',
    });
  });

  it('keeps the user’s own values for those headers', async () => {
    const res = await nodeHttpFetch(at('/echo'), {
      headers: { accept: 'application/json', 'Accept-Encoding': 'identity', 'user-agent': 'mine' },
    });
    expect((await echoOf(res)).headers).toMatchObject({
      accept: 'application/json',
      'accept-encoding': 'identity',
      'user-agent': 'mine',
    });
  });
});

describe('nodeHttpFetch: aborting', () => {
  it('never sends when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(nodeHttpFetch(at('/echo'), { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(vi.mocked(http.request)).not.toHaveBeenCalled();
  });

  it('ends a response body that is still streaming', async () => {
    const controller = new AbortController();
    const res = await nodeHttpFetch(at('/stream'), { signal: controller.signal });
    if (!res.body) throw new Error('expected a streaming body');
    const chunks = res.body[Symbol.asyncIterator]();
    const first = await chunks.next();
    expect(Buffer.from(first.value ?? []).toString()).toBe('first chunk');

    controller.abort();
    await expect(chunks.next()).rejects.toThrow();
  });
});

describe('nodeHttpFetch: readable network errors', () => {
  it('reports a refused connection with the host and code', async () => {
    await expect(nodeHttpFetch(new URL('http://127.0.0.1:1/'), {})).rejects.toThrow(
      'Connection refused (127.0.0.1:1) [ECONNREFUSED]',
    );
  });

  it('reports a connection the server resets', async () => {
    await expect(nodeHttpFetch(at('/reset'), {})).rejects.toThrow(
      `Connection reset by the server (${at('/').host}) [ECONNRESET]`,
    );
  });

  it('reports a TLS failure (https to a plain HTTP server)', async () => {
    const url = new URL(server.url.replace('http:', 'https:'));
    const error = await nodeHttpFetch(url, {}).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      new RegExp(`^TLS error: .+ \\(${url.host}\\) \\[(EPROTO|ERR_SSL_\\w+)\\]$`),
    );
  });

  it.each([
    ['ENOTFOUND', 'Host not found (nowhere.test) [ENOTFOUND]'],
    ['ETIMEDOUT', 'Connection timed out (nowhere.test) [ETIMEDOUT]'],
    ['CERT_HAS_EXPIRED', 'TLS error: certificate has expired (nowhere.test) [CERT_HAS_EXPIRED]'],
  ])('maps %s to a readable message', async (code, message) => {
    const cause = networkError(
      code,
      code === 'CERT_HAS_EXPIRED' ? 'certificate has expired ' : undefined,
    );
    vi.mocked(http.request).mockImplementationOnce(failingRequest(cause));
    const error = await nodeHttpFetch(new URL('http://nowhere.test/'), {}).catch(
      (err: unknown) => err,
    );
    expect(error).toMatchObject({ message, cause });
  });

  it.each([
    ['an unknown code', networkError('EWEIRD', 'something odd')],
    ['no code', new Error('plain failure')],
  ])('passes an error with %s through unchanged', async (_label, cause) => {
    vi.mocked(http.request).mockImplementationOnce(failingRequest(cause));
    await expect(nodeHttpFetch(new URL('http://nowhere.test/'), {})).rejects.toBe(cause);
  });
});

describe('nodeHttpFetch: ports', () => {
  it('reaches a server on port 6000, which fetch refuses as a "bad port"', async (ctx) => {
    let server6000: TestServer;
    try {
      server6000 = await startTestServer(6000);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        ctx.skip(`port 6000 is not available on this machine (${code})`);
      }
      throw err;
    }
    try {
      const res = await nodeHttpFetch(new URL('http://127.0.0.1:6000/echo'), {});
      expect(res.status).toBe(200);
      expect((await echoOf(res)).url).toBe('/echo');
    } finally {
      await server6000.close();
    }
  });
});

describe('nodeHttpFetch: connection cleanup', () => {
  /** The server side of the connection closes, and the transport left no abort listener. */
  async function expectReleased(id: string, signal: AbortSignal): Promise<void> {
    await expect.poll(() => server.socketClosed(id)).toBe(true);
    await expect.poll(() => getEventListeners(signal, 'abort')).toHaveLength(0);
  }

  it('closes the connection when the reader stops early in a gzip body', async () => {
    const { signal } = new AbortController();
    const res = await nodeHttpFetch(at('/gzip-stream?id=truncated'), { signal });
    let received = 0;
    for await (const chunk of res.body ?? []) {
      received += chunk.byteLength;
      if (received > 1_000_000) break;
    }
    expect(received).toBeGreaterThan(1_000_000);
    await expectReleased('truncated', signal);
  });

  it('fails on a corrupt gzip body and closes the connection', async () => {
    const { signal } = new AbortController();
    const res = await nodeHttpFetch(at('/corrupt-gzip?id=corrupt'), { signal });
    await expect(bodyText(res)).rejects.toThrow('incorrect header check');
    await expectReleased('corrupt', signal);
  });

  it('closes the connection when the engine truncates a body at its size cap', async () => {
    // The 50 MB cap is a constant, but gzip-compressed zeros reach it from about 50 KB on the
    // wire. Wrapping the transport (the engine's fetch seam) exposes the signal it is given.
    let signal: AbortSignal | undefined;
    const spyingTransport: Transport = (url, init) => {
      signal = init.signal ?? undefined;
      return nodeHttpFetch(url, init);
    };
    const engine = new HttpEngine(
      new VariableResolver(),
      new InMemoryStorage(),
      new RecordingTelemetry(),
      spyingTransport,
      emptyJar,
      unusedOAuth,
    );
    const result = await engine.send({
      sendId: 'cap',
      projectId: 'none',
      request: makeRequest({ url: at('/gzip-stream?id=engine').href }),
    });
    expect(result).toMatchObject({ status: 200, truncated: true, sizeBytes: MAX_RESPONSE_BYTES });
    if (!signal) throw new Error('the engine did not pass a signal');
    await expectReleased('engine', signal);
  }, 20_000);
});

describe('nodeHttpFetch: response headers', () => {
  it('keeps repeated headers: Set-Cookie separate, others joined', async () => {
    const res = await nodeHttpFetch(at('/multi-headers'), {});
    const entries = [...res.headers.entries()];
    expect(entries.filter(([name]) => name === 'set-cookie')).toEqual([
      ['set-cookie', 'a=1; Path=/'],
      ['set-cookie', 'b=2; Path=/'],
    ]);
    expect(res.headers.get('x-multi')).toBe('x, y');
  });
});

describe('nodeHttpFetch: cookies and byte bodies', () => {
  /** A jar that answers `jar=<host>` for the test server only and records every call. */
  const fakeJar = () => {
    const gets: string[] = [];
    const stores: [string, string[]][] = [];
    const hooks: CookieHooks = {
      get: (url) => {
        gets.push(url.href);
        return Promise.resolve(url.origin === server.url ? 'jar=1' : '');
      },
      store: (url, setCookie) => {
        stores.push([url.href, setCookie]);
        return Promise.resolve();
      },
    };
    return { gets, stores, hooks };
  };

  it('reads and stores the jar on every redirect hop, keeping a user Cookie', async () => {
    const jar = fakeJar();
    const res = await nodeHttpFetch(redirect(302, '/echo'), {
      headers: { cookie: 'u=1' },
      cookies: jar.hooks,
    });
    expect((await echoOf(res)).headers.cookie).toBe('u=1; jar=1');
    expect(jar.gets).toHaveLength(2);
    expect(jar.stores).toHaveLength(2);
  });

  it('drops the user Cookie across origins and sends no empty Cookie header', async () => {
    const jar = fakeJar();
    const res = await nodeHttpFetch(redirect(302, `${other.url}/echo`), {
      headers: { cookie: 'u=1' },
      cookies: jar.hooks,
    });
    expect((await echoOf(res)).headers.cookie).toBeUndefined();
  });

  it('joins several user Cookie rows and the jar into one header', async () => {
    const jar = fakeJar();
    const res = await nodeHttpFetch(at('/echo'), {
      headers: [
        ['Cookie', 'a=1'],
        ['X-Other', 'x'],
        ['cookie', 'b=2'],
      ],
      cookies: jar.hooks,
    });
    const echo = await echoOf(res);
    expect(echo.headers.cookie).toBe('a=1; b=2; jar=1');
    expect(echo.rawHeaders.filter((h) => h.toLowerCase() === 'cookie')).toHaveLength(1);
  });

  it('sends without jar cookies when the jar cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await nodeHttpFetch(at('/echo'), {
      headers: { cookie: 'u=1' },
      cookies: { get: () => Promise.reject(new Error('bad jar')), store: () => Promise.resolve() },
    });
    expect(res.status).toBe(200);
    expect((await echoOf(res)).headers.cookie).toBe('u=1');
  });

  it('passes every Set-Cookie header to the jar', async () => {
    const jar = fakeJar();
    await nodeHttpFetch(at('/multi-headers'), { cookies: jar.hooks });
    expect(jar.stores[0]?.[1]).toEqual(['a=1; Path=/', 'b=2; Path=/']);
  });

  it('sends a byte body with its length', async () => {
    const res = await nodeHttpFetch(at('/echo'), {
      method: 'POST',
      body: new Uint8Array(Buffer.from('bytes!')),
    });
    const echo = await echoOf(res);
    expect(echo.body).toBe('bytes!');
    expect(echo.headers['content-length']).toBe('6');
  });
});
