/**
 * OAuth 2.0 end to end against the fake authorize/token endpoints of the test server, through
 * the real transport. The "browser" is the test: it follows the login redirect itself and
 * requests the loopback callback.
 */
import { createServer } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CookieJarService } from '../../src/main/services/cookie-jar';
import { HttpEngine } from '../../src/main/services/http-engine';
import { nodeHttpFetch } from '../../src/main/services/http-transport';
import { OAuthService } from '../../src/main/services/oauth';
import { VariableResolver } from '../../src/main/services/variable-resolver';
import type { OAuth2Auth } from '../../src/shared/models';
import { makeRequest } from '../support/builders';
import { RecordingTelemetry } from '../support/fakes';
import { InMemoryStorage } from '../support/in-memory-storage';
import { startTestServer, type EchoBody, type TestServer } from '../support/test-server';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(async () => {
  await server.close();
});

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => {
        resolve(port);
      });
    });
  });
}

const oauth2 = (patch: Partial<OAuth2Auth> = {}): OAuth2Auth => ({
  type: 'oauth2',
  grantType: 'client_credentials',
  accessTokenUrl: `${server.url}/oauth/token`,
  authUrl: `${server.url}/oauth/authorize`,
  clientId: 'cid',
  clientSecret: 'csecret',
  scope: 'read',
  redirectUri: '',
  clientAuth: 'header',
  accessToken: '',
  refreshToken: '',
  expiresAt: null,
  headerPrefix: 'Bearer',
  ...patch,
});

/** Records the URLs the service asks the OS to open. */
let opened: string[];
let service: OAuthService;
beforeEach(() => {
  opened = [];
  service = new OAuthService(nodeHttpFetch, (url) => {
    opened.push(url);
    return Promise.resolve();
  });
});

/** Waits for the login page to be opened, then "logs in": returns the loopback callback URL. */
async function login(): Promise<URL> {
  await vi.waitFor(() => {
    expect(opened).toHaveLength(1);
  });
  const page = await fetch(opened[0] ?? '', { redirect: 'manual' });
  expect(page.status).toBe(302);
  return new URL(page.headers.get('location') ?? '');
}

describe('client credentials', () => {
  it.each(['header', 'body'] as const)('gets a token with client auth in the %s', async (how) => {
    const tokens = await service.getToken(oauth2({ clientAuth: how }), 'r1');
    expect(tokens.accessToken).toMatch(/^at-\d+$/);
    expect(tokens.refreshToken).toBe('');
    expect(tokens.expiresAt).toBeGreaterThan(Date.now());
    const sent = server.tokenRequests.at(-1);
    expect(sent?.form).toMatchObject({ grant_type: 'client_credentials', scope: 'read' });
    if (how === 'header') expect(sent?.form.client_secret).toBeUndefined();
    else expect(sent?.headers.authorization).toBeUndefined();
  });

  it('reports a rejected client', async () => {
    await expect(service.getToken(oauth2({ clientSecret: 'wrong' }), 'r1')).rejects.toThrow(
      'Token request failed (401): invalid_client',
    );
  });
});

describe('authorization code with PKCE', () => {
  it('logs in through the loopback redirect and exchanges the code', async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/callback`;
    const pending = service.getToken(
      oauth2({ grantType: 'authorization_code', redirectUri }),
      'r1',
    );

    const callback = await login();
    const authorize = new URL(opened[0] ?? '');
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: 'cid',
      redirect_uri: redirectUri,
      scope: 'read',
      code_challenge_method: 'S256',
    });
    expect(authorize.searchParams.get('state')).toMatch(/^[\w-]{16,}$/);
    expect(callback.origin).toBe(`http://127.0.0.1:${String(port)}`);

    const page = await fetch(callback);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Login complete');

    const tokens = await pending;
    expect(tokens.accessToken).toMatch(/^at-\d+$/);
    expect(tokens.refreshToken).toMatch(/^rt-\d+$/);
    // The fake server only issues tokens when sha256(code_verifier) matches the challenge.
    expect(server.tokenRequests.at(-1)?.form).toMatchObject({
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    });
    expect(server.tokenRequests.at(-1)?.form.code_verifier).toMatch(/^[\w-]{43}$/);
  });

  it('ignores a callback with the wrong state and keeps waiting for the real one', async () => {
    const port = await freePort();
    const pending = service.getToken(
      oauth2({
        grantType: 'authorization_code',
        redirectUri: `http://127.0.0.1:${String(port)}/cb`,
      }),
      'r1',
    );
    const callback = await login();

    const forged = new URL(callback);
    forged.searchParams.set('state', 'attacker');
    expect((await fetch(forged)).status).toBe(404);
    const noState = new URL(callback);
    noState.searchParams.delete('state');
    expect((await fetch(noState)).status).toBe(404);

    expect((await fetch(callback)).status).toBe(200);
    expect((await pending).accessToken).toMatch(/^at-/);
  });

  it('listens on 127.0.0.1 only, even for a localhost redirect URI', async () => {
    const port = await freePort();
    const pending = service.getToken(
      oauth2({
        grantType: 'authorization_code',
        redirectUri: `http://localhost:${String(port)}/cb`,
      }),
      'r1',
    );
    const settled = pending.catch((err: unknown) => err);
    await login();
    await expect(fetch(`http://[::1]:${String(port)}/cb`)).rejects.toThrow();
    service.cancel('r1');
    expect(await settled).toEqual(new Error('Login cancelled'));
  });

  it('fails on an error redirect, and on a code the server did not issue', async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/cb`;
    const denied = service.getToken(oauth2({ grantType: 'authorization_code', redirectUri }), 'r1');
    const settled = denied.catch((err: unknown) => err);
    const callback = await login();
    callback.searchParams.delete('code');
    callback.searchParams.set('error', 'access_denied');
    await fetch(callback);
    expect(String(await settled)).toContain('Authorization failed: access_denied');

    opened = [];
    const forgedCode = service.getToken(
      oauth2({ grantType: 'authorization_code', redirectUri }),
      'r1',
    );
    const settled2 = forgedCode.catch((err: unknown) => err);
    const callback2 = await login();
    callback2.searchParams.set('code', 'code-forged');
    await fetch(callback2);
    expect(String(await settled2)).toContain('Token request failed (400): invalid_grant');
  });

  it('times out, and a new flow cancels the one in progress', async () => {
    const quick = new OAuthService(nodeHttpFetch, () => Promise.resolve(), 50);
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/cb`;
    await expect(
      quick.getToken(oauth2({ grantType: 'authorization_code', redirectUri }), 'r1'),
    ).rejects.toThrow('Login timed out after 50 ms');

    const first = service
      .getToken(oauth2({ grantType: 'authorization_code', redirectUri }), 'r1')
      .catch((err: unknown) => err);
    await vi.waitFor(() => {
      expect(opened).toHaveLength(1);
    });
    const second = service.getToken(oauth2(), 'r1');
    expect(await first).toEqual(new Error('Login cancelled'));
    expect((await second).accessToken).toMatch(/^at-/);
  });
});

describe('refresh on send', () => {
  let storage: InMemoryStorage;
  let engine: HttpEngine;
  beforeEach(() => {
    storage = new InMemoryStorage();
    engine = new HttpEngine(
      new VariableResolver(),
      storage,
      new RecordingTelemetry(),
      nodeHttpFetch,
      new CookieJarService(storage.cookies),
      service,
    );
  });
  const send = (auth: OAuth2Auth, path = '/echo') =>
    engine.send({
      sendId: 's',
      projectId: 'p',
      request: makeRequest({ url: `${server.url}${path}`, auth }),
    });

  it('refreshes an expired token first and returns the new tokens', async () => {
    const result = await send(
      oauth2({ accessToken: 'old', refreshToken: 'rt-1', expiresAt: Date.now() - 1000 }),
    );
    expect(result.status).toBe(200);
    expect(result.tokens?.accessToken).toMatch(/^at-\d+$/);
    expect(result.tokens?.refreshToken).toMatch(/^rt-\d+$/);
    const echo = JSON.parse(result.bodyText) as EchoBody;
    expect(echo.headers.authorization).toBe(`Bearer ${result.tokens?.accessToken ?? ''}`);
    expect(server.tokenRequests.at(-1)?.form).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
    });
  });

  it('does not refresh a token that is still valid, or one without expiry', async () => {
    const before = server.tokenRequests.length;
    for (const expiresAt of [Date.now() + 60_000, null]) {
      const result = await send(oauth2({ accessToken: 'live', refreshToken: 'rt-1', expiresAt }));
      expect((JSON.parse(result.bodyText) as EchoBody).headers.authorization).toBe('Bearer live');
      expect(result.tokens).toBeUndefined();
    }
    expect(server.tokenRequests).toHaveLength(before);
  });

  it('fails the send when the refresh fails, without sending the request', async () => {
    const result = await send(
      oauth2({ accessToken: 'old', refreshToken: 'revoked', expiresAt: Date.now() - 1 }),
      '/echo?id=after-failed-refresh',
    );
    expect(result).toMatchObject({ status: 0 });
    expect(result.error).toBe('Token refresh failed: Token request failed (400): invalid_grant');
    expect(server.socketClosed('after-failed-refresh')).toBeUndefined();
  });

  it('never sends jar cookies to the token endpoint', async () => {
    await engine.send({
      sendId: 'c',
      projectId: 'p',
      request: makeRequest({
        url: `${server.url}/set-cookie?c=${encodeURIComponent('sid=s3cret; Path=/')}`,
      }),
    });
    const result = await send(
      oauth2({ accessToken: 'old', refreshToken: 'rt-2', expiresAt: Date.now() - 1 }),
    );
    // The API request itself gets the cookie; the token request on the same host does not.
    expect((JSON.parse(result.bodyText) as EchoBody).headers.cookie).toBe('sid=s3cret');
    expect(server.tokenRequests.at(-1)?.headers.cookie).toBeUndefined();

    await service.getToken(oauth2(), 'r1');
    expect(server.tokenRequests.at(-1)?.headers.cookie).toBeUndefined();
  });
});
