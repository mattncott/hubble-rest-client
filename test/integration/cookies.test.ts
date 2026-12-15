/**
 * The cookie jar through the real engine, transport and JsonFileStorage: cookies set by the
 * test server are sent back, follow redirects by host, never leak to another host, and are
 * persisted with their values sealed.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CookieJarService } from '../../src/main/services/cookie-jar';
import { HttpEngine } from '../../src/main/services/http-engine';
import { nodeHttpFetch } from '../../src/main/services/http-transport';
import { JsonFileStorage } from '../../src/main/services/storage/json-file-storage';
import { VariableResolver } from '../../src/main/services/variable-resolver';
import type { KeyValue } from '../../src/shared/models';
import { makeRequest } from '../support/builders';
import { FakeCipher, RecordingTelemetry } from '../support/fakes';
import { OAuthService } from '../../src/main/services/oauth';
import { startTestServer, type EchoBody, type TestServer } from '../support/test-server';

let server: TestServer;
/** The same server under another host name: a different cookie domain. */
let other: string;
beforeAll(async () => {
  server = await startTestServer();
  other = server.url.replace('127.0.0.1', 'localhost');
});
afterAll(async () => {
  await server.close();
});

let root: string;
let storage: JsonFileStorage;
let jar: CookieJarService;
let engine: HttpEngine;
let sends = 0;

const open = () => {
  storage = new JsonFileStorage(join(root, 'data'), new FakeCipher());
  jar = new CookieJarService(storage.cookies);
  engine = new HttpEngine(
    new VariableResolver(),
    storage,
    new RecordingTelemetry(),
    nodeHttpFetch,
    jar,
    new OAuthService(nodeHttpFetch, () => Promise.resolve()),
  );
};
beforeEach(async (context) => {
  root = await mkdtemp(join(tmpdir(), 'hubble-cookies-'));
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  open();
});

const setCookie = (base: string, cookies: string[], to?: string) =>
  `${base}/set-cookie?${cookies.map((c) => `c=${encodeURIComponent(c)}`).join('&')}${
    to === undefined ? '' : `&to=${encodeURIComponent(to)}`
  }`;
const get = async (url: string, headers: KeyValue[] = []) => {
  const result = await engine.send({
    sendId: `s-${String(++sends)}`,
    projectId: 'p',
    request: makeRequest({ url, headers }),
  });
  expect(result.error).toBeUndefined();
  return result;
};
const cookieAt = async (url: string, headers: KeyValue[] = []) =>
  (JSON.parse((await get(url, headers)).bodyText) as EchoBody).headers.cookie;

describe('cookie jar on the wire', () => {
  it('sends back a cookie the server set, by path', async () => {
    await get(setCookie(server.url, ['sid=abc; Path=/', 'scoped=1; Path=/echo/admin']));
    expect(await cookieAt(`${server.url}/echo`)).toBe('sid=abc');
    expect(await cookieAt(`${server.url}/echo/admin`)).toBe('scoped=1; sid=abc');
  });

  it('stores cookies set on a redirect hop and sends them on the next hop', async () => {
    const result = await get(setCookie(server.url, ['hop=1; Path=/'], `${server.url}/echo`));
    expect((JSON.parse(result.bodyText) as EchoBody).headers.cookie).toBe('hop=1');
  });

  it('does not leak cookies to another host, directly or across a redirect', async () => {
    await get(setCookie(server.url, ['sid=abc; Path=/']));
    expect(await cookieAt(`${other}/echo`)).toBeUndefined();
    const viaRedirect = await get(
      `${server.url}/redirect/302?to=${encodeURIComponent(`${other}/echo`)}`,
    );
    expect((JSON.parse(viaRedirect.bodyText) as EchoBody).headers.cookie).toBeUndefined();
  });

  it('keeps a user Cookie header on same-origin hops and drops it cross-origin', async () => {
    await get(setCookie(server.url, ['jar=1; Path=/']));
    const user = [{ key: 'Cookie', value: 'user=1', enabled: true }];
    const same = await cookieAt(`${server.url}/redirect/302?to=/echo`, user);
    expect(same).toBe('user=1; jar=1');
    const cross = await cookieAt(
      `${server.url}/redirect/307?to=${encodeURIComponent(`${other}/echo`)}`,
      user,
    );
    expect(cross).toBeUndefined();
  });

  it('expires a cookie the server deletes', async () => {
    await get(setCookie(server.url, ['sid=abc; Path=/']));
    await get(setCookie(server.url, ['sid=; Path=/; Max-Age=0']));
    expect(await cookieAt(`${server.url}/echo`)).toBeUndefined();
  });

  it('neither stores nor sends cookies when the setting is off', async () => {
    await get(setCookie(server.url, ['before=1; Path=/']));
    await storage.updateSettings({ cookiesEnabled: false });
    await get(setCookie(server.url, ['while-off=1; Path=/']));
    expect(await cookieAt(`${server.url}/echo`)).toBeUndefined();
    expect((await jar.list()).map((c) => c.name)).toEqual(['before']);

    await storage.updateSettings({ cookiesEnabled: true });
    expect(await cookieAt(`${server.url}/echo`)).toBe('before=1');
  });
});

describe('cookie persistence', () => {
  it('persists cookies with sealed values; a new session loads only persistent ones', async () => {
    await get(
      setCookie(server.url, [
        'session=PLAINTEXT-SESSION; Path=/; HttpOnly',
        `kept=PLAINTEXT-KEPT; Path=/; Max-Age=3600`,
      ]),
    );
    const onDisk = await readFile(join(root, 'data', 'cookies.json'), 'utf8');
    expect(onDisk).not.toContain('PLAINTEXT');
    expect(onDisk).toContain('"$enc"');
    expect(JSON.parse(onDisk)).toMatchObject({ schemaVersion: 1 });

    open(); // A new app session: fresh storage, jar and engine on the same folder.
    expect(await cookieAt(`${server.url}/echo`)).toBe('kept=PLAINTEXT-KEPT');
  });

  it.each([
    [
      'undecryptable',
      JSON.stringify({ schemaVersion: 1, cookies: [{ key: 'a', value: { $enc: 'bm9wZQ==' } }] }),
    ],
    ['invalid JSON', '{ not json'],
  ])('starts empty with an %s cookies.json, kept aside, and keeps working', async (_, content) => {
    const data = join(root, 'data');
    await storage.updateSettings({}); // Creates the data folder.
    await writeFile(join(data, 'cookies.json'), content);

    expect(await cookieAt(`${server.url}/echo`)).toBeUndefined(); // The send still works.
    expect(await jar.list()).toEqual([]);
    expect((await readdir(data)).filter((f) => f.startsWith('cookies.json.'))).toHaveLength(1);

    await get(setCookie(server.url, ['fresh=1; Path=/']));
    expect(await cookieAt(`${server.url}/echo`)).toBe('fresh=1');
    await jar.clear();
    expect(await jar.list()).toEqual([]);
  });

  it('lists cookies without their values; delete and clear persist', async () => {
    await get(
      setCookie(server.url, ['a=VALUE-A; Path=/; Max-Age=3600', 'b=VALUE-B; Path=/; Secure']),
    );
    const list = await jar.list();
    expect(JSON.stringify(list)).not.toContain('VALUE-');
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ domain: '127.0.0.1', path: '/', name: 'a' }),
        expect.objectContaining({ name: 'b', expires: null }),
      ]),
    );

    await jar.delete('127.0.0.1', '/', 'a');
    open();
    expect((await jar.list()).map((c) => c.name)).not.toContain('a');

    await jar.clear();
    open();
    expect(await jar.list()).toEqual([]);
  });
});
