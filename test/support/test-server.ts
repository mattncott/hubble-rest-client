/**
 * A local `node:http` server for HTTP engine integration tests and E2E (127.0.0.1, random port).
 *
 *   ANY  /echo[?…]       200 JSON { method, url, headers, body }, plus an `x-method` header
 *   GET  /status/<code>  that status, text body "status <code>"
 *   GET  /delay/<ms>     200 "done" after <ms> (for timeout and cancel)
 *   GET  /gzip           gzip-encoded JSON { compressed: true }
 *   GET  /latin1         "café" encoded as ISO-8859-1 (text/plain; charset=iso-8859-1)
 *   GET  /binary         bytes 0..255 as application/octet-stream
 *   GET  /png            a few PNG signature bytes as image/png
 *   GET  /untyped-binary non-UTF-8 bytes with no content-type
 *   GET  /bytes/<n>      n bytes of "a" as text/plain
 *   ANY  /redirect/<code>?to=<url>  that status with `Location: <url>` (no Location without `to`)
 *   ANY  /loop           302 back to /loop, forever
 *   ANY  /encoded/<enc>[?status=<code>]  JSON { encoded: "<enc>" } compressed with gzip, x-gzip,
 *                        deflate or br (any other <enc> is sent uncompressed under that label);
 *                        with status 204/304 only the header, no body
 *   ANY  /reset          destroys the socket without answering (ECONNRESET)
 *   GET  /stream         200 headers and a first chunk, then never ends (abort mid-body)
 *   GET  /gzip-stream?id=<id>   gzip-encoded zeros, forever (as fast as the client reads)
 *   GET  /corrupt-gzip?id=<id>  `content-encoding: gzip` with a non-gzip body that never ends
 *   GET  /multi-headers  two Set-Cookie headers and X-Multi sent twice (x, then y)
 *
 * Routes given `?id=<id>` record their connection: `socketClosed(id)` says whether the server
 * side of it has closed (it stays open if the client leaks the connection).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { brotliCompressSync, createGzip, deflateSync, gzipSync } from 'node:zlib';

export interface TestServer {
  /** e.g. `http://127.0.0.1:53211` */
  url: string;
  close: () => Promise<void>;
  /** For routes called with `?id=<id>`: has the server side of that connection closed? */
  socketClosed: (id: string) => boolean | undefined;
}

export interface EchoBody {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const ENCODERS: Partial<Record<string, (body: string) => Buffer>> = {
  gzip: gzipSync,
  'x-gzip': gzipSync,
  deflate: deflateSync,
  br: brotliCompressSync,
};

/** Starts on a random free port, or on `port` (rejects with EADDRINUSE if it is taken). */
export async function startTestServer(port = 0): Promise<TestServer> {
  const timers = new Set<NodeJS.Timeout>();
  const sockets = new Map<string, boolean>(); // id → closed
  const server = createServer((req, res) => {
    const id = new URL(req.url ?? '/', 'http://test').searchParams.get('id');
    if (id !== null) {
      sockets.set(id, false);
      req.socket.once('close', () => sockets.set(id, true));
    }
    void handle(req, res, timers);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    socketClosed: (id) => sockets.get(id),
    close: () =>
      new Promise<void>((resolve, reject) => {
        timers.forEach(clearTimeout);
        server.closeAllConnections();
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  timers: Set<NodeJS.Timeout>,
): Promise<void> {
  const url = req.url ?? '/';
  const path = url.split('?')[0] ?? '/';
  const query = new URL(url, 'http://test').searchParams;
  const [, route = '', arg = ''] = path.split('/');

  switch (route) {
    case 'echo': {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const echo: EchoBody = {
        method: req.method ?? '',
        url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      res.setHeader('x-method', echo.method); // Readable on HEAD, which has no body.
      send(res, 200, 'application/json', JSON.stringify(echo));
      return;
    }
    case 'status': {
      const code = Number(arg);
      res.statusCode = code;
      res.setHeader('content-type', 'text/plain');
      res.end(code === 204 || code === 304 ? undefined : `status ${code}`);
      return;
    }
    case 'delay': {
      const timer = setTimeout(() => {
        timers.delete(timer);
        send(res, 200, 'text/plain', 'done');
      }, Number(arg));
      timers.add(timer);
      return;
    }
    case 'gzip':
      res.setHeader('content-encoding', 'gzip');
      send(res, 200, 'application/json', gzipSync(JSON.stringify({ compressed: true })));
      return;
    case 'latin1':
      send(res, 200, 'text/plain; charset=iso-8859-1', Buffer.from([0x63, 0x61, 0x66, 0xe9]));
      return;
    case 'binary':
      send(
        res,
        200,
        'application/octet-stream',
        Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
      );
      return;
    case 'png':
      send(res, 200, 'image/png', PNG_BYTES);
      return;
    case 'untyped-binary':
      send(res, 200, undefined, Buffer.from([0xff, 0xfe, 0x00, 0xc3]));
      return;
    case 'bytes':
      send(res, 200, 'text/plain', 'a'.repeat(Number(arg)));
      return;
    case 'redirect': {
      const to = query.get('to');
      req.resume();
      res.writeHead(Number(arg), to === null ? {} : { location: to });
      res.end();
      return;
    }
    case 'loop':
      res.writeHead(302, { location: '/loop' });
      res.end();
      return;
    case 'encoded': {
      const status = Number(query.get('status') ?? 200);
      if (status === 204 || status === 304) {
        res.writeHead(status, { 'content-encoding': arg });
        res.end();
        return;
      }
      // An encoding without an encoder is sent as plain text, labelled with that encoding.
      const encode = ENCODERS[arg] ?? ((body: string) => Buffer.from(body));
      res.setHeader('content-encoding', arg);
      send(res, 200, 'application/json', encode(JSON.stringify({ encoded: arg })));
      return;
    }
    case 'reset':
      req.socket.destroy();
      return;
    case 'stream':
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('first chunk');
      return;
    case 'gzip-stream': {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
      const gzip = createGzip();
      gzip.pipe(res);
      const zeros = Buffer.alloc(64 * 1024);
      // Write until gzip pushes back, then again on 'drain': endless, but paced by the reader.
      const pump = (): void => {
        while (!res.destroyed && gzip.write(zeros));
      };
      gzip.on('drain', pump);
      res.on('close', () => gzip.destroy());
      pump();
      return;
    }
    case 'corrupt-gzip':
      res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
      res.write('this is not gzip data');
      return;
    case 'multi-headers':
      res.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
      res.setHeader('x-multi', ['x', 'y']);
      send(res, 200, 'text/plain', 'ok');
      return;
  }
  send(res, 404, 'text/plain', 'not found');
}

function send(
  res: ServerResponse,
  status: number,
  contentType: string | undefined,
  body: string | Buffer,
): void {
  res.statusCode = status;
  if (contentType) res.setHeader('content-type', contentType);
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}
