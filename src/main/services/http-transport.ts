import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Duplex, pipeline, Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from 'node:zlib';

/** The part of a fetch `Response` the engine reads. A real `Response` satisfies it (tests). */
export interface TransportResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: AsyncIterable<Uint8Array> | null;
}

/** The cookie jar as the transport sees it: read before and store after every hop. */
export interface CookieHooks {
  /** The `Cookie` header value for `url` ('' when none match). */
  get(url: URL): Promise<string>;
  store(url: URL, setCookie: string[]): Promise<void>;
}

/** Request headers in wire order, with the names' case as typed. */
export type HeaderList = [string, string][];

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function getHeader(list: HeaderList, name: string): string | undefined {
  return list.find(([n]) => sameName(n, name))?.[1];
}

/** Replaces the first `name` header in place (dropping any others), or appends it. */
export function setHeader(list: HeaderList, name: string, value: string): HeaderList {
  const at = list.findIndex(([n]) => sameName(n, name));
  if (at === -1) return [...list, [name, value]];
  return list.flatMap((h, i): HeaderList =>
    i === at ? [[name, value]] : sameName(h[0], name) ? [] : [h],
  );
}

export function deleteHeader(list: HeaderList, name: string): HeaderList {
  return list.filter(([n]) => !sameName(n, name));
}

/**
 * A body streamed from disk, never held in memory. `open` is called for every hop, so a 307/308
 * redirect sends it again from the start; `length` is its size in bytes (the Content-Length).
 */
export interface UploadBody {
  open: () => Readable;
  length: number;
}

/**
 * `body` is a string or bytes, or `upload` a streamed body; `cookies` enables the jar (omitted
 * for OAuth token requests). Headers given as a `[name, value][]` list are sent in that order
 * and case.
 */
export type TransportInit = RequestInit & { cookies?: CookieHooks; upload?: UploadBody };

type Body = string | Uint8Array | UploadBody;

/** Sends one request: `nodeHttpFetch` in the app, a fake `fetch` in unit tests. */
export type Transport = (url: URL, init: TransportInit) => Promise<TransportResponse>;

/** Same limit as fetch's `redirect: 'follow'`. */
const MAX_REDIRECTS = 20;
const REDIRECTS = [301, 302, 303, 307, 308];
/** Sent unless the user set them (fetch sends similar defaults). */
const DEFAULT_HEADERS = [
  ['Accept', '*/*'],
  ['Accept-Encoding', 'gzip, deflate, br'],
  ['User-Agent', 'hubble-rest-client'],
] as const;
/**
 * The only headers kept on a redirect to another origin: user headers can carry credentials under
 * any name (X-Api-Key…), so everything else is dropped, Authorization, Cookie and Host included.
 */
const CROSS_ORIGIN_KEEP = [
  'content-type',
  'content-length',
  'content-encoding',
  'accept',
  'accept-encoding',
  'user-agent',
];
const BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
];
const DECODERS: Partial<Record<string, () => Duplex>> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createDeflateDecoder,
  br: createBrotliDecompress,
};
const READABLE_ERRORS: Partial<Record<string, string>> = {
  ECONNREFUSED: 'Connection refused',
  ENOTFOUND: 'Host not found',
  ETIMEDOUT: 'Connection timed out',
  ECONNRESET: 'Connection reset by the server',
};
const TLS_CODE = /^(ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|EPROTO$)/;

/**
 * A fetch-like transport on `node:http`/`node:https` (architecture.md §5). Unlike Node's
 * fetch (undici) it reaches every port (no "bad port" list) and sends any header, Host
 * included. Follows redirects like `redirect: 'follow'`, decodes gzip/deflate/br, and destroys
 * the request when the signal aborts.
 */
export async function nodeHttpFetch(url: URL, init: TransportInit): Promise<TransportResponse> {
  let method = (init.method ?? 'GET').toUpperCase();
  const signal = init.signal ?? new AbortController().signal;
  let headers: HeaderList = Array.isArray(init.headers)
    ? init.headers.map(([name, value]): [string, string] => [name, value])
    : [...new Headers(init.headers)];
  let body: Body | undefined =
    init.upload ??
    (typeof init.body === 'string' || init.body instanceof Uint8Array ? init.body : undefined);
  for (const [name, value] of DEFAULT_HEADERS) {
    if (getHeader(headers, name) === undefined) headers.push([name, value]);
  }
  const { cookies } = init;
  // A user-set Cookie header is kept (same origin only) and the jar's cookies are appended.
  // Several Cookie rows are joined into one header, as a browser sends them.
  let userCookie = headers
    .filter(([name]) => name.toLowerCase() === 'cookie')
    .map(([, value]) => value)
    .join('; ');

  for (let hop = 0; ; hop++) {
    // A streamed body is framed by its own length, whatever the user set.
    if (body !== undefined && isUpload(body)) {
      headers = setHeader(headers, 'Content-Length', String(body.length));
    } else if (body !== undefined && getHeader(headers, 'content-length') === undefined) {
      headers.push(['Content-Length', String(Buffer.byteLength(body))]);
    }
    if (cookies) {
      // A jar that cannot be read must not break sending: send without its cookies.
      const jarCookie = await cookies.get(url).catch((err: unknown) => {
        console.error('Could not read cookies:', err);
        return '';
      });
      const merged = [userCookie, jarCookie].filter(Boolean).join('; ');
      headers = merged ? setHeader(headers, 'Cookie', merged) : deleteHeader(headers, 'cookie');
    }
    const res = await sendOnce(url, method, headers, body, signal);
    if (cookies) await cookies.store(url, res.headersDistinct['set-cookie'] ?? []);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (!REDIRECTS.includes(status) || location === undefined) return toResponse(res, method);
    res.resume(); // Discard the redirect body so the socket is freed.
    if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);

    const next = new URL(location, url);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new Error(`Redirect to an unsupported protocol: ${next.protocol}`);
    }
    if (url.protocol === 'https:' && next.protocol === 'http:') {
      throw new Error('Refused to follow a redirect from HTTPS to HTTP');
    }
    // fetch rules: 303 becomes GET (except HEAD), and so does a POST after 301/302.
    if ((status === 303 && method !== 'HEAD') || (status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
      for (const name of BODY_HEADERS) headers = deleteHeader(headers, name);
    }
    if (next.origin !== url.origin) {
      headers = headers.filter(([name]) => CROSS_ORIGIN_KEEP.includes(name.toLowerCase()));
      userCookie = '';
    }
    url = next;
  }
}

function sendOnce(
  url: URL,
  method: string,
  headers: HeaderList,
  body: Body | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    // The flat [name, value, …] form keeps the order, case and repeats of the headers; Node
    // then adds no Host header itself.
    const list: HeaderList =
      getHeader(headers, 'host') === undefined ? [['Host', url.host], ...headers] : headers;
    const req = request(url, { method, headers: list.flat() });
    // Destroying the request also ends a response body that is still streaming.
    const onAbort = (): void => {
      req.destroy(new Error('aborted'));
    };
    const cleanup = (): void => {
      signal.removeEventListener('abort', onAbort);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // Detach once the exchange is over: request failed, or the response ended or was destroyed.
    req.on('close', cleanup);
    req.on('response', (res) => {
      res.on('close', () => {
        cleanup();
        // The server answered before the upload finished (an early 307, 401 or 413): stop
        // sending, which also closes the file.
        if (!req.writableFinished) req.destroy();
      });
      resolve(res);
    });
    req.on('error', (err) => {
      reject(readableError(err, url));
    });
    if (body !== undefined && isUpload(body)) {
      // Not pipeline: it would abort the request on a read error, reported as a reset. Here the
      // read error itself rejects (via 'error'), and a request that ends closes the file.
      const source = body.open();
      source.on('error', (err) => {
        req.destroy(new Error(`Cannot read file: ${err.message}`, { cause: err }));
      });
      // A file that changed size since it was measured would break the framing: a short body
      // leaves the server waiting, a long one spills into the connection. Fail instead.
      const changed = () => new Error('The file changed size while it was being sent');
      let sent = 0;
      source.on('data', (chunk: Buffer) => {
        sent += chunk.byteLength;
        // The request goes first, so the chunk pipe is about to write never reaches the wire.
        if (sent > body.length) req.destroy(changed());
      });
      source.on('end', () => {
        if (sent !== body.length) req.destroy(changed());
      });
      req.on('close', () => {
        source.destroy();
      });
      source.pipe(req);
    } else req.end(body);
  });
}

function isUpload(body: Body): body is UploadBody {
  return typeof body === 'object' && 'open' in body;
}

function toResponse(res: IncomingMessage, method: string): TransportResponse {
  const status = res.statusCode ?? 0;
  const headers = new Headers();
  for (const [name, values] of Object.entries(res.headersDistinct)) {
    for (const value of values ?? []) headers.append(name, value);
  }
  // No body to decode: a decoder would fail on the empty stream.
  const empty = method === 'HEAD' || status === 204 || status === 304;
  const encoding = headers.get('content-encoding')?.trim().toLowerCase() ?? '';
  const decoder = empty ? undefined : DECODERS[encoding]?.();
  // pipeline (unlike pipe) destroys `res` and its socket when the decoder errors or the reader
  // stops early (truncation); errors reach the reader through the decoder.
  const stream: Readable = decoder ? pipeline(res, decoder, () => undefined) : res;
  return { status, statusText: res.statusMessage ?? '', headers, body: stream };
}

/**
 * `deflate` should be zlib-wrapped (RFC 9110), but some servers send raw deflate. The first two
 * bytes tell them apart, as browsers do: a zlib header is CM 8 with a check sum divisible by 31.
 */
function createDeflateDecoder(): Duplex {
  return Duplex.from(async function* (source: AsyncIterable<Buffer>) {
    const it = source[Symbol.asyncIterator]();
    let head = Buffer.alloc(0);
    while (head.length < 2) {
      const next = await it.next();
      if (next.done) break;
      head = Buffer.concat([head, next.value]);
    }
    if (head.length === 0) return; // An empty body: inflating nothing would be an error.
    const zlib =
      head.length >= 2 && (head.readUInt8(0) & 0x0f) === 8 && head.readUInt16BE(0) % 31 === 0;
    const inflate = zlib ? createInflate() : createInflateRaw();
    const rest = async function* () {
      yield head;
      for (let next = await it.next(); !next.done; next = await it.next()) yield next.value;
    };
    // Source and inflate errors both end up on `inflate`, so they reach the reader.
    pipeline(Readable.from(rest()), inflate, () => undefined);
    yield* inflate;
  });
}

/** Turns Node's network error codes into readable messages that keep the code. */
function readableError(err: Error & { code?: string }, url: URL): Error {
  const code = err.code ?? '';
  const label =
    READABLE_ERRORS[code] ?? (TLS_CODE.test(code) ? `TLS error: ${err.message.trim()}` : null);
  return label === null ? err : new Error(`${label} (${url.host}) [${code}]`, { cause: err });
}
