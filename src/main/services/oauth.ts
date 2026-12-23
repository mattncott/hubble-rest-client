import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { OAUTH_TIMEOUT_MS } from '../../shared/constants';
import { DEFAULT_REDIRECT_URI, type OAuth2Auth, type OAuthTokens } from '../../shared/models';
import { isLoopbackHttpUrl } from '../../shared/url';
import type { Transport } from './http-transport';

const MAX_TOKEN_RESPONSE_BYTES = 1024 * 1024;

/**
 * OAuth 2.0 client: client credentials, authorization code (always PKCE S256 with a loopback
 * redirect) and refresh. Token requests go through the transport without the cookie jar.
 */
export class OAuthService {
  /** The flow in progress per request id. */
  private readonly flows = new Map<string, AbortController>();
  /** Redirect ports our own login servers are listening on. */
  private readonly listening = new Set<number>();

  constructor(
    private readonly fetchImpl: Transport,
    /** Opens a URL in the system browser (`openHttpUrl` in the app). */
    private readonly openBrowser: (url: string) => Promise<void>,
    private readonly timeoutMs = OAUTH_TIMEOUT_MS,
  ) {}

  /** Runs the grant's flow for a request; a new flow cancels that request's flow in progress. */
  async getToken(auth: OAuth2Auth, requestId: string): Promise<OAuthTokens> {
    this.cancel(requestId);
    const controller = new AbortController();
    this.flows.set(requestId, controller);
    const { signal } = controller;
    try {
      if (auth.grantType === 'client_credentials') {
        return await this.tokenRequest(
          auth,
          { grant_type: 'client_credentials', ...(auth.scope ? { scope: auth.scope } : {}) },
          signal,
        );
      }
      const redirectUri = auth.redirectUri || DEFAULT_REDIRECT_URI;
      const verifier = randomBytes(32).toString('base64url');
      const code = await this.authorize(auth, redirectUri, verifier, signal);
      return await this.tokenRequest(
        auth,
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        signal,
      );
    } finally {
      if (this.flows.get(requestId) === controller) this.flows.delete(requestId);
    }
  }

  /** Cancels only this request's flow. */
  cancel(requestId: string): void {
    this.flows.get(requestId)?.abort();
  }

  refresh(auth: OAuth2Auth, signal?: AbortSignal): Promise<OAuthTokens> {
    return this.tokenRequest(
      auth,
      { grant_type: 'refresh_token', refresh_token: auth.refreshToken },
      signal,
    );
  }

  /** Opens the login page and waits for the redirect on a one-shot loopback server. */
  private authorize(
    auth: OAuth2Auth,
    redirectUri: string,
    verifier: string,
    signal: AbortSignal,
  ): Promise<string> {
    const redirect = parseUrl(redirectUri, 'Redirect URI');
    if (!isLoopbackHttpUrl(redirect.href)) {
      throw new Error(`The redirect URI must be a loopback http URL, e.g. ${DEFAULT_REDIRECT_URI}`);
    }
    const state = randomBytes(16).toString('base64url');
    const authUrl = parseUrl(auth.authUrl, 'Auth URL');
    const query = authUrl.searchParams;
    query.set('response_type', 'code');
    query.set('client_id', auth.clientId);
    query.set('redirect_uri', redirectUri);
    if (auth.scope) query.set('scope', auth.scope);
    query.set('state', state);
    query.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    query.set('code_challenge_method', 'S256');

    return new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', redirect.origin);
        // Anything but the callback (favicon, stray requests, a wrong state) is refused and ignored.
        if (url.pathname !== redirect.pathname || url.searchParams.get('state') !== state) {
          res.writeHead(404).end();
          return;
        }
        const error = url.searchParams.get('error');
        const code = url.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(
          error || !code
            ? 'Login failed. You can close this tab.'
            : 'Login complete. You can close this tab and return to Hubble.',
        );
        if (error || !code) {
          const description = url.searchParams.get('error_description');
          finish(
            new Error(
              `Authorization failed: ${error ?? 'no code'}${description ? ` (${description})` : ''}`,
            ),
          );
        } else finish(null, code);
      });
      const port = Number(redirect.port || 80);
      const listening = this.listening;
      const timer = setTimeout(() => {
        finish(new Error(`Login timed out after ${formatDuration(this.timeoutMs)}`));
      }, this.timeoutMs);
      const onAbort = (): void => {
        finish(new Error('Login cancelled'));
      };
      function finish(err: Error | null, code?: string): void {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (server.listening) listening.delete(port);
        server.close();
        server.closeAllConnections();
        if (err) reject(err);
        else resolve(code ?? '');
      }
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        onAbort();
        return;
      }
      server.on('error', (err: Error & { code?: string }) => {
        finish(
          new Error(
            err.code === 'EADDRINUSE' && listening.has(port)
              ? `Another login is already waiting on port ${String(port)}; finish or cancel it first`
              : `Could not listen on ${redirect.host}: ${err.message}`,
          ),
        );
      });
      server.listen(port, '127.0.0.1', () => {
        listening.add(port);
        this.openBrowser(authUrl.href).catch((err: unknown) => {
          finish(err instanceof Error ? err : new Error(String(err)));
        });
      });
    });
  }

  private async tokenRequest(
    auth: OAuth2Auth,
    params: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<OAuthTokens> {
    const url = parseUrl(auth.accessTokenUrl, 'Access token URL');
    const form = new URLSearchParams(params);
    const headers = new Headers({
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    if (auth.clientAuth === 'header' && auth.clientSecret) {
      // RFC 6749 §2.3.1: form-encode both parts before Basic encoding.
      const enc = (v: string): string => new URLSearchParams({ v }).toString().slice(2);
      const basic = Buffer.from(`${enc(auth.clientId)}:${enc(auth.clientSecret)}`).toString(
        'base64',
      );
      headers.set('Authorization', `Basic ${basic}`);
    } else {
      form.set('client_id', auth.clientId);
      if (auth.clientSecret) form.set('client_secret', auth.clientSecret);
    }
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers,
      body: form.toString(),
      ...(signal ? { signal } : {}),
    });
    const text = await readText(response.body);
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null) data = parsed as Record<string, unknown>;
    } catch {
      data = Object.fromEntries(new URLSearchParams(text)); // Some servers reply form-encoded.
    }
    const accessToken = data.access_token;
    if (response.status >= 400 || typeof accessToken !== 'string' || accessToken === '') {
      // The raw response is not echoed: a malformed reply could still carry a token or secret.
      const reason =
        [data.error, data.error_description].filter((v) => typeof v === 'string').join(': ') ||
        'no access_token in the response';
      throw new Error(`Token request failed (${String(response.status)}): ${reason}`);
    }
    const expiresIn = Number(data.expires_in);
    const refreshToken =
      typeof data.refresh_token === 'string' ? data.refresh_token : (params.refresh_token ?? '');
    // Tokens are stored in template fields: a server must not be able to plant a variable or tag.
    if (accessToken.includes('{{') || refreshToken.includes('{{')) {
      throw new Error('Token request failed: the server sent a token containing "{{"');
    }
    return {
      accessToken,
      refreshToken,
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : null,
    };
  }
}

function formatDuration(ms: number): string {
  if (ms % 60_000 === 0) return `${String(ms / 60_000)} minute${ms === 60_000 ? '' : 's'}`;
  return ms % 1000 === 0 ? `${String(ms / 1000)} s` : `${String(ms)} ms`;
}

function parseUrl(raw: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${label} must be an http or https URL`);
  }
  return url;
}

async function readText(body: AsyncIterable<Uint8Array> | null): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    chunks.push(chunk);
    size += chunk.byteLength;
    if (size > MAX_TOKEN_RESPONSE_BYTES) throw new Error('Token response is too large');
  }
  return Buffer.concat(chunks).toString('utf8');
}
