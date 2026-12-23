import { createServer } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import type { OAuth2Auth } from '../../shared/models';
import type { Transport, TransportInit } from './http-transport';
import { OAuthService } from './oauth';

const auth = (patch: Partial<OAuth2Auth> = {}): OAuth2Auth => ({
  type: 'oauth2',
  grantType: 'client_credentials',
  accessTokenUrl: 'https://id.test/token',
  authUrl: 'https://id.test/authorize?prompt=login',
  clientId: 'my client',
  clientSecret: 's&cret',
  scope: 'read write',
  redirectUri: '',
  clientAuth: 'header',
  accessToken: '',
  refreshToken: '',
  expiresAt: null,
  headerPrefix: 'Bearer',
  ...patch,
});

/** A token endpoint that records requests and answers with `reply`. */
function tokenEndpoint(reply: unknown, status = 200, raw = false) {
  const calls: { url: URL; init: TransportInit; form: URLSearchParams }[] = [];
  const fetchImpl: Transport = (url, init) => {
    calls.push({ url, init, form: new URLSearchParams(init.body as string) });
    return Promise.resolve(new Response(raw ? String(reply) : JSON.stringify(reply), { status }));
  };
  return { calls, fetchImpl };
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => {
        resolve(port);
      });
    });
  });
}

describe('client credentials', () => {
  it('posts the grant with Basic client auth and never uses the cookie jar', async () => {
    const { calls, fetchImpl } = tokenEndpoint({
      access_token: 'at',
      refresh_token: 'rt',
      expires_in: 60,
    });
    const before = Date.now();
    const tokens = await new OAuthService(fetchImpl, vi.fn()).getToken(auth(), 'r1');
    expect(tokens.accessToken).toBe('at');
    expect(tokens.refreshToken).toBe('rt');
    expect(tokens.expiresAt).toBeGreaterThanOrEqual(before + 60_000);
    const call = calls[0];
    expect(call?.init.method).toBe('POST');
    expect(call?.init.cookies).toBeUndefined();
    expect(call?.form.get('grant_type')).toBe('client_credentials');
    expect(call?.form.get('scope')).toBe('read write');
    expect(call?.form.has('client_id')).toBe(false);
    const header = new Headers(call?.init.headers).get('authorization') ?? '';
    expect(Buffer.from(header.replace('Basic ', ''), 'base64').toString()).toBe(
      'my+client:s%26cret',
    );
  });

  it('sends client credentials in the body when asked, or when there is no secret', async () => {
    const { calls, fetchImpl } = tokenEndpoint({ access_token: 'at' });
    const service = new OAuthService(fetchImpl, vi.fn());
    const tokens = await service.getToken(auth({ clientAuth: 'body', scope: '' }), 'r1');
    expect(tokens).toEqual({ accessToken: 'at', refreshToken: '', expiresAt: null });
    expect(calls[0]?.form.get('client_secret')).toBe('s&cret');
    expect(calls[0]?.form.has('scope')).toBe(false);
    await service.getToken(auth({ clientSecret: '' }), 'r1');
    expect(calls[1]?.form.get('client_id')).toBe('my client');
    expect(calls[1]?.form.has('client_secret')).toBe(false);
  });

  it('accepts a form-encoded token response', async () => {
    const { fetchImpl } = tokenEndpoint('access_token=at2&token_type=bearer', 200, true);
    expect((await new OAuthService(fetchImpl, vi.fn()).getToken(auth(), 'r1')).accessToken).toBe(
      'at2',
    );
  });

  it('reports token errors and invalid URLs', async () => {
    const { fetchImpl } = tokenEndpoint(
      { error: 'invalid_client', error_description: 'nope' },
      401,
    );
    const service = new OAuthService(fetchImpl, vi.fn());
    await expect(service.getToken(auth(), 'r1')).rejects.toThrow(
      'Token request failed (401): invalid_client: nope',
    );
    await expect(service.getToken(auth({ accessTokenUrl: 'file:///x' }), 'r1')).rejects.toThrow(
      'must be an http or https URL',
    );
    await expect(service.getToken(auth({ accessTokenUrl: 'nope' }), 'r1')).rejects.toThrow(
      'is not a valid URL',
    );
  });

  it('refuses an oversized token response', async () => {
    const fetchImpl: Transport = () =>
      Promise.resolve(new Response(new Uint8Array(1024 * 1024 + 1)));
    await expect(new OAuthService(fetchImpl, vi.fn()).getToken(auth(), 'r1')).rejects.toThrow(
      'too large',
    );
  });
});

describe('refresh', () => {
  it('posts the refresh token and keeps it when the server sends no new one', async () => {
    const { calls, fetchImpl } = tokenEndpoint({ access_token: 'new' });
    const tokens = await new OAuthService(fetchImpl, vi.fn()).refresh(auth({ refreshToken: 'rt' }));
    expect(tokens).toEqual({ accessToken: 'new', refreshToken: 'rt', expiresAt: null });
    expect(calls[0]?.form.get('grant_type')).toBe('refresh_token');
    expect(calls[0]?.form.get('refresh_token')).toBe('rt');
  });
});

describe('tokens containing {{', () => {
  const token = 'x{{$response requestId:r2}}';
  it.each([
    ['access', { access_token: token }],
    ['refresh', { access_token: 'at', refresh_token: token }],
  ])('refuses such an %s token on login and on refresh, without showing it', async (_, reply) => {
    const service = new OAuthService(tokenEndpoint(reply).fetchImpl, vi.fn());
    const refused = new Error('Token request failed: the server sent a token containing "{{"');
    await expect(service.getToken(auth(), 'r1')).rejects.toEqual(refused);
    await expect(service.refresh(auth({ refreshToken: 'old' }))).rejects.toEqual(refused);
  });
});

describe('authorization code', () => {
  /** Plays the browser: follows the auth URL to the loopback redirect with `params`. */
  const browser =
    (params: (url: URL) => Record<string, string>, after?: (res: Response) => void) =>
    async (href: string): Promise<void> => {
      const url = new URL(href);
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      // A stray request is ignored.
      expect((await fetch(new URL('/favicon.ico', redirect))).status).toBe(404);
      for (const [k, v] of Object.entries(params(url))) redirect.searchParams.set(k, v);
      const res = await fetch(redirect);
      after?.(res);
    };

  it('uses PKCE S256 and a state, and exchanges the code', async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/callback`;
    const { calls, fetchImpl } = tokenEndpoint({ access_token: 'at', refresh_token: 'rt' });
    let authUrl: URL | undefined;
    const open = browser((url) => {
      authUrl = url;
      return { code: 'the-code', state: url.searchParams.get('state') ?? '' };
    });
    const tokens = await new OAuthService(fetchImpl, open).getToken(
      auth({ grantType: 'authorization_code', redirectUri }),
      'r1',
    );
    expect(tokens.accessToken).toBe('at');
    expect(authUrl?.searchParams.get('prompt')).toBe('login');
    expect(authUrl?.searchParams.get('response_type')).toBe('code');
    expect(authUrl?.searchParams.get('code_challenge_method')).toBe('S256');
    const form = calls[0]?.form;
    expect(form?.get('code')).toBe('the-code');
    expect(form?.get('redirect_uri')).toBe(redirectUri);
    const verifier = form?.get('code_verifier') ?? '';
    const { createHash } = await import('node:crypto');
    expect(authUrl?.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
  });

  it('ignores a wrong state and fails on an error redirect', async () => {
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/cb`;
    const { fetchImpl } = tokenEndpoint({});
    const open = async (href: string): Promise<void> => {
      const url = new URL(href);
      const redirect = new URL(redirectUri);
      redirect.searchParams.set('state', 'forged');
      redirect.searchParams.set('code', 'x');
      expect((await fetch(redirect)).status).toBe(404);
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      redirect.searchParams.set('error', 'access_denied');
      redirect.searchParams.set('error_description', 'User said no');
      await fetch(redirect);
    };
    await expect(
      new OAuthService(fetchImpl, open).getToken(
        auth({ grantType: 'authorization_code', redirectUri }),
        'r1',
      ),
    ).rejects.toThrow('Authorization failed: access_denied (User said no)');
  });

  it('can be cancelled, and times out', async () => {
    const { fetchImpl } = tokenEndpoint({});
    const service = new OAuthService(fetchImpl, () => Promise.resolve(), 50);
    const port = await freePort();
    const a = auth({
      grantType: 'authorization_code',
      redirectUri: `http://127.0.0.1:${String(port)}/cb`,
    });
    const first = service.getToken(a, 'r1');
    await new Promise((r) => setTimeout(r, 10));
    service.cancel('r1');
    await expect(first).rejects.toThrow('Login cancelled');
    await expect(service.getToken(a, 'r1')).rejects.toThrow('Login timed out after 50 ms');
  });

  it('says another login holds the redirect port', async () => {
    const { fetchImpl } = tokenEndpoint({});
    const service = new OAuthService(fetchImpl, () => Promise.resolve());
    const port = await freePort();
    const redirectUri = `http://127.0.0.1:${String(port)}/cb`;
    const first = service.getToken(auth({ grantType: 'authorization_code', redirectUri }), 'r1');
    await new Promise((r) => setTimeout(r, 10));
    await expect(
      service.getToken(auth({ grantType: 'authorization_code', redirectUri }), 'r2'),
    ).rejects.toThrow(
      `Another login is already waiting on port ${String(port)}; finish or cancel it first`,
    );
    service.cancel('r1');
    await expect(first).rejects.toThrow('Login cancelled');
  });

  it('cancels only the flow of the given request', async () => {
    const { fetchImpl } = tokenEndpoint({ access_token: 'at' });
    const service = new OAuthService(fetchImpl, () => Promise.resolve());
    const port = await freePort();
    const login = service.getToken(
      auth({ grantType: 'authorization_code', redirectUri: `http://127.0.0.1:${String(port)}/cb` }),
      'r1',
    );
    await new Promise((r) => setTimeout(r, 10));
    // Another request's token, and a cancel aimed at it, leave r1's login running.
    expect((await service.getToken(auth(), 'r2')).accessToken).toBe('at');
    service.cancel('r2');
    const outcome = await Promise.race([
      login.then(
        () => 'settled',
        () => 'settled',
      ),
      new Promise((r) => {
        setTimeout(() => {
          r('running');
        }, 30);
      }),
    ]);
    expect(outcome).toBe('running');
    service.cancel('r1');
    await expect(login).rejects.toThrow('Login cancelled');
  });

  it("doesn't echo a token response that has no access_token", async () => {
    const { fetchImpl } = tokenEndpoint({ token: 'SECRET-IN-REPLY' });
    await expect(new OAuthService(fetchImpl, vi.fn()).getToken(auth(), 'r1')).rejects.toThrow(
      'Token request failed (200): no access_token in the response',
    );
  });

  it('refuses a non-loopback redirect URI and reports a failing browser', async () => {
    const { fetchImpl } = tokenEndpoint({});
    await expect(
      new OAuthService(fetchImpl, vi.fn()).getToken(
        auth({ grantType: 'authorization_code', redirectUri: 'https://evil.test/cb' }),
        'r1',
      ),
    ).rejects.toThrow('loopback');
    const port = await freePort();
    await expect(
      new OAuthService(fetchImpl, () => Promise.reject(new Error('no browser'))).getToken(
        auth({
          grantType: 'authorization_code',
          redirectUri: `http://127.0.0.1:${String(port)}/cb`,
        }),
        'r1',
      ),
    ).rejects.toThrow('no browser');
  });

  it('reports a port that is already in use', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const { port } = blocker.address() as { port: number };
    const { fetchImpl } = tokenEndpoint({});
    await expect(
      new OAuthService(fetchImpl, vi.fn()).getToken(
        auth({
          grantType: 'authorization_code',
          redirectUri: `http://127.0.0.1:${String(port)}/cb`,
        }),
        'r1',
      ),
    ).rejects.toThrow('Could not listen');
    blocker.close();
  });
});
