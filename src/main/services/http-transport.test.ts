import { EventEmitter, getEventListeners } from 'node:events';
import * as http from 'node:http';
import * as https from 'node:https';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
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
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof https>();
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

  it('drops every user header but the content and accept ones on a cross-origin redirect', async () => {
    const res = await nodeHttpFetch(redirect(307, `${other.url}/echo`), {
      method: 'POST',
      body: 'x',
      headers: {
        authorization: 'Bearer t',
        'proxy-authorization': 'Basic x',
        cookie: 'a=1',
        host: 'custom.example',
        'x-api-key': 'secret',
        'content-type': 'text/plain',
        accept: 'text/html',
        'user-agent': 'mine',
      },
    });
    const { headers } = await echoOf(res);
    expect(headers.authorization).toBeUndefined();
    expect(headers['proxy-authorization']).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(headers['x-api-key']).toBeUndefined();
    expect(headers.host).toBe(new URL(other.url).host);
    expect(headers).toMatchObject({
      'content-type': 'text/plain',
      'content-length': '1',
      accept: 'text/html',
      'user-agent': 'mine',
      'accept-encoding': 'gzip, deflate, br',
    });
  });

  it('keeps custom headers on a same-origin redirect', async () => {
    const res = await nodeHttpFetch(redirect(302, '/echo'), { headers: { 'x-api-key': 'k' } });
    expect((await echoOf(res)).headers['x-api-key']).toBe('k');
  });

  it('refuses to follow a redirect from HTTPS to HTTP', async () => {
    // The first hop "is" https: it is served by the local http server.
    vi.mocked(https.request).mockImplementationOnce(((u: URL, options: http.RequestOptions) =>
      http.request(new URL(u.pathname + u.search, server.url), options)) as typeof https.request);
    const start = `https://secure.test/redirect/302?to=${encodeURIComponent(`${server.url}/echo`)}`;
    await expect(nodeHttpFetch(new URL(start), {})).rejects.toThrow(
      'Refused to follow a redirect from HTTPS to HTTP',
    );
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

describe('nodeHttpFetch: streamed uploads', () => {
  const upload = (text: string) => {
    const open = vi.fn(() => Readable.from([Buffer.from(text)]));
    return { open, length: Buffer.byteLength(text) };
  };

  it('streams the body with its Content-Length', async () => {
    const body = upload('streamed');
    const echo = await echoOf(await nodeHttpFetch(at('/echo'), { method: 'PUT', upload: body }));
    expect(echo).toMatchObject({ method: 'PUT', body: 'streamed' });
    expect(echo.headers['content-length']).toBe('8');
    expect(body.open).toHaveBeenCalledOnce();
  });

  it('frames a streamed body by its own length, whatever Content-Length the user set', async () => {
    const echo = await echoOf(
      await nodeHttpFetch(at('/echo'), {
        method: 'POST',
        headers: [['Content-Length', '999']],
        upload: upload('six b!'),
      }),
    );
    expect(echo.body).toBe('six b!');
    expect(echo.headers['content-length']).toBe('6');
  });

  it.each([307, 308])('%i opens the body again for the next hop', async (status) => {
    const body = upload('again');
    const res = await nodeHttpFetch(redirect(status, '/echo'), { method: 'POST', upload: body });
    expect(await echoOf(res)).toMatchObject({ method: 'POST', body: 'again' });
    expect(body.open).toHaveBeenCalledTimes(2);
  });

  it('303 drops a streamed body without opening it again', async () => {
    const body = upload('dropped');
    const res = await nodeHttpFetch(redirect(303, '/echo'), { method: 'POST', upload: body });
    expect(await echoOf(res)).toMatchObject({ method: 'GET', body: '' });
    expect(body.open).toHaveBeenCalledOnce();
  });

  it.each([301, 302])('%i turns a POST into a GET without opening the body again', async (s) => {
    const body = upload('dropped');
    const res = await nodeHttpFetch(redirect(s, '/echo'), { method: 'POST', upload: body });
    const echo = await echoOf(res);
    expect(echo).toMatchObject({ method: 'GET', body: '' });
    expect(echo.headers['content-length']).toBeUndefined();
    expect(body.open).toHaveBeenCalledOnce();
  });

  it('301 keeps a PUT and sends the streamed body again', async () => {
    const body = upload('kept');
    const res = await nodeHttpFetch(redirect(301, '/echo'), { method: 'PUT', upload: body });
    expect(await echoOf(res)).toMatchObject({ method: 'PUT', body: 'kept' });
    expect(body.open).toHaveBeenCalledTimes(2);
  });

  it('a 307 to another origin re-sends the same body there, and nothing else', async () => {
    const body = upload('moved');
    const res = await nodeHttpFetch(redirect(307, `${other.url}/echo`), {
      method: 'POST',
      upload: body,
    });
    const echo = await echoOf(res);
    expect(echo).toMatchObject({ method: 'POST', body: 'moved' });
    expect(echo.headers['content-length']).toBe('5');
  });

  it('fails the request when the body cannot be read', async () => {
    const failing = new Readable({
      read() {
        this.destroy(new Error('disk gone'));
      },
    });
    await expect(
      nodeHttpFetch(at('/echo'), { method: 'POST', upload: { open: () => failing, length: 9 } }),
    ).rejects.toThrow('Cannot read file: disk gone');
  });

  // Without the check a short body leaves the server waiting until the timeout, and a long one
  // spills into the connection as a second request.
  it.each([
    ['shorter', 'short', 10],
    ['longer', 'much too long', 4],
  ])('fails at once when the body is %s than its Content-Length', async (_label, text, length) => {
    const started = Date.now();
    await expect(
      nodeHttpFetch(at('/echo'), {
        method: 'POST',
        upload: { open: () => Readable.from([Buffer.from(text)]), length },
        signal: AbortSignal.timeout(5000),
      }),
    ).rejects.toThrow('The file changed size while it was being sent');
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it('never puts bytes past the Content-Length on the wire when the file grew', async () => {
    // A raw socket server: it records every byte and never answers.
    const received: Buffer[] = [];
    let closed!: () => void;
    const done = new Promise<void>((resolve) => (closed = resolve));
    const tcp = createTcpServer((socket) => {
      socket.on('data', (d) => received.push(d));
      socket.on('close', closed);
    });
    await new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', resolve));
    const { port } = tcp.address() as AddressInfo;
    // The declared 4 bytes go out first (headers and all), then the file "grows".
    const grown = async function* () {
      yield Buffer.from('abcd');
      await new Promise((resolve) => setTimeout(resolve, 50));
      yield Buffer.from('GET /second HTTP/1.1\r\nHost: x\r\n\r\n');
    };
    try {
      await expect(
        nodeHttpFetch(new URL(`http://127.0.0.1:${String(port)}/up`), {
          method: 'POST',
          upload: { open: () => Readable.from(grown()), length: 4 },
        }),
      ).rejects.toThrow('The file changed size');
      await done;
    } finally {
      tcp.close();
    }
    const wire = Buffer.concat(received).toString();
    const bodyStart = wire.indexOf('\r\n\r\n');
    const sentBody = bodyStart === -1 ? '' : wire.slice(bodyStart + 4);
    expect(sentBody.length).toBeLessThanOrEqual(4);
    expect(wire).not.toContain('/second');
  });

  it('stops sending and closes the file when the server answers before the upload ends', async () => {
    let destroyed!: () => void;
    const closedFile = new Promise<void>((resolve) => (destroyed = resolve));
    // An endless "file": without the fix it is read (and sent) forever.
    const endless = new Readable({
      read() {
        this.push(Buffer.alloc(64 * 1024));
      },
      destroy(err, cb) {
        destroyed();
        cb(err);
      },
    });
    const res = await nodeHttpFetch(at('/status/413'), {
      method: 'POST',
      upload: { open: () => endless, length: 1e12 },
    });
    expect(res.status).toBe(413);
    await bodyText(res);
    await closedFile;
    expect(endless.destroyed).toBe(true);
  });
});

describe('nodeHttpFetch: response bodies', () => {
  it.each(['gzip', 'x-gzip', 'deflate', 'br'])('decodes %s', async (encoding) => {
    const res = await nodeHttpFetch(at(`/encoded/${encoding}`), {});
    expect(res.headers.get('content-encoding')).toBe(encoding);
    expect(JSON.parse(await bodyText(res))).toEqual({ encoded: encoding });
  });

  it('decodes deflate sent raw, without the zlib wrapper', async () => {
    const res = await nodeHttpFetch(at('/encoded/deflate?as=raw'), {});
    expect(JSON.parse(await bodyText(res))).toEqual({ encoded: 'deflate' });
  });

  it('reports a deflate body that is neither zlib nor raw deflate as an error', async () => {
    const res = await nodeHttpFetch(at('/encoded/deflate?as=plain'), {});
    await expect(bodyText(res)).rejects.toThrow();
  });

  it('decodes zlib deflate whose first chunk is one byte (the header spans chunks)', async () => {
    const res = await nodeHttpFetch(at('/encoded/deflate?as=split'), {});
    expect(JSON.parse(await bodyText(res))).toEqual({ encoded: 'deflate' });
  });

  it.each([
    ['a truncated zlib body', 'cut'],
    ['gzip bytes labelled deflate', 'gzip'],
  ])('fails on %s instead of returning partial or garbled text', async (_label, as) => {
    const res = await nodeHttpFetch(at(`/encoded/deflate?as=${as}`), {});
    await expect(bodyText(res)).rejects.toThrow();
  });

  it('fails on a truncated gzip body', async () => {
    const res = await nodeHttpFetch(at('/encoded/gzip?as=cut'), {});
    await expect(bodyText(res)).rejects.toThrow('unexpected end of file');
  });

  it('decodes an empty deflate body to nothing', async () => {
    const res = await nodeHttpFetch(at('/encoded/deflate?status=200&as=empty'), {});
    expect(await bodyText(res)).toBe('');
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

  it.each(['deflate', 'raw'])(
    'closes the connection when the reader stops early in a %s body',
    async (enc) => {
      const { signal } = new AbortController();
      const res = await nodeHttpFetch(at(`/gzip-stream?id=early-${enc}&enc=${enc}`), { signal });
      let received = 0;
      for await (const chunk of res.body ?? []) {
        received += chunk.byteLength;
        if (received > 1_000_000) break;
      }
      expect(received).toBeGreaterThan(1_000_000);
      await expectReleased(`early-${enc}`, signal);
    },
  );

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
