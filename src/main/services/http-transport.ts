import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline, type Readable, type Transform } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/** The part of a fetch `Response` the engine reads. A real `Response` satisfies it (tests). */
export interface TransportResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: AsyncIterable<Uint8Array> | null;
}

/** Sends one request: `nodeHttpFetch` in the app, a fake `fetch` in unit tests. */
export type Transport = (url: URL, init: RequestInit) => Promise<TransportResponse>;

/** Same limit as fetch's `redirect: 'follow'`. */
const MAX_REDIRECTS = 20;
const REDIRECTS = [301, 302, 303, 307, 308];
/** Sent unless the user set them (fetch sends similar defaults). */
const DEFAULT_HEADERS = [
  ['Accept', '*/*'],
  ['Accept-Encoding', 'gzip, deflate, br'],
  ['User-Agent', 'hubble-rest-client'],
] as const;
/** Request headers that must not leak to another origin on a redirect (as fetch does). */
const CROSS_ORIGIN_DROP = ['authorization', 'proxy-authorization', 'cookie', 'host'];
const BODY_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'content-location',
];
// ponytail: zlib-wrapped deflate only; add a raw-deflate fallback if a server needs it.
const DECODERS: Partial<Record<string, () => Transform>> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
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
export async function nodeHttpFetch(url: URL, init: RequestInit): Promise<TransportResponse> {
  let method = (init.method ?? 'GET').toUpperCase();
  const signal = init.signal ?? new AbortController().signal;
  const headers = new Headers(init.headers);
  let body = typeof init.body === 'string' ? init.body : undefined;
  for (const [name, value] of DEFAULT_HEADERS) if (!headers.has(name)) headers.set(name, value);

  for (let hop = 0; ; hop++) {
    if (body !== undefined && !headers.has('content-length')) {
      headers.set('Content-Length', String(Buffer.byteLength(body)));
    }
    const res = await sendOnce(url, method, headers, body, signal);
    const status = res.statusCode ?? 0;
    const location = res.headers.location;
    if (!REDIRECTS.includes(status) || location === undefined) return toResponse(res, method);
    res.resume(); // Discard the redirect body so the socket is freed.
    if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);

    const next = new URL(location, url);
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new Error(`Redirect to an unsupported protocol: ${next.protocol}`);
    }
    // fetch rules: 303 becomes GET (except HEAD), and so does a POST after 301/302.
    if ((status === 303 && method !== 'HEAD') || (status < 303 && method === 'POST')) {
      method = 'GET';
      body = undefined;
      for (const name of BODY_HEADERS) headers.delete(name);
    }
    if (next.origin !== url.origin) for (const name of CROSS_ORIGIN_DROP) headers.delete(name);
    url = next;
  }
}

function sendOnce(
  url: URL,
  method: string,
  headers: Headers,
  body: string | undefined,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(url, { method, headers: Object.fromEntries(headers) });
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
      res.on('close', cleanup);
      resolve(res);
    });
    req.on('error', (err) => {
      reject(readableError(err, url));
    });
    req.end(body);
  });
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

/** Turns Node's network error codes into readable messages that keep the code. */
function readableError(err: Error & { code?: string }, url: URL): Error {
  const code = err.code ?? '';
  const label =
    READABLE_ERRORS[code] ?? (TLS_CODE.test(code) ? `TLS error: ${err.message.trim()}` : null);
  return label === null ? err : new Error(`${label} (${url.host}) [${code}]`, { cause: err });
}
