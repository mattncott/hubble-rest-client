import { Cookie, CookieJar } from 'tough-cookie';
import type { CookieInfo } from '../../shared/models';
import type { CookieHooks } from './http-transport';
import type { CookieRepository } from './storage/types';

/**
 * The cookie jar. tough-cookie does the domain/path/public-suffix matching (and drops expired
 * cookies). Persistent cookies are loaded from storage on first use and saved after every change;
 * session cookies (no Expires/Max-Age) live in memory only, so they end with the app, as in a
 * browser.
 */
export class CookieJarService implements CookieHooks {
  private jar: Promise<CookieJar> | undefined;

  constructor(private readonly repo: CookieRepository) {}

  async get(url: URL): Promise<string> {
    return (await this.load()).getCookieString(url.href);
  }

  /** Stores Set-Cookie headers from a response. Invalid cookies are ignored, never thrown. */
  async store(url: URL, setCookie: string[]): Promise<void> {
    if (setCookie.length === 0) return;
    try {
      const jar = await this.load();
      for (const header of setCookie) {
        const c = await jar.setCookie(header, url.href, { ignoreError: true });
        if (c && pin(c)) await jar.store.putCookie(c);
      }
      await this.save();
    } catch (err) {
      console.error('Could not store cookies:', err);
    }
  }

  async list(): Promise<CookieInfo[]> {
    const cookies = await (await this.load()).store.getAllCookies();
    return cookies
      .filter((c) => (c.expiryTime() ?? Infinity) > Date.now())
      .map((c) => ({
        // Stored cookies always have a domain and path (load() skips any without).
        domain: String(c.domain),
        path: String(c.path),
        name: c.key,
        expires: c.isPersistent() ? (c.expiryDate()?.toISOString() ?? null) : null,
        secure: c.secure,
        httpOnly: c.httpOnly,
      }));
  }

  async delete(domain: string, path: string, name: string): Promise<void> {
    await (await this.load()).store.removeCookie(domain, path, name);
    await this.save();
  }

  async clear(): Promise<void> {
    await (await this.load()).removeAllCookies();
    await this.save();
  }

  /**
   * Loads the jar once. A stored jar that cannot be read (undecryptable, invalid JSON) is moved
   * aside and the session starts with an empty jar; a failure that leaves nothing usable is not
   * cached, so the next call tries again.
   */
  private load(): Promise<CookieJar> {
    this.jar ??= (async () => {
      const jar = new CookieJar();
      try {
        for (const raw of await this.repo.loadCookies()) {
          const cookie = Cookie.fromJSON(raw);
          // Session cookies saved by older versions are dropped too: this is a new session.
          if (cookie?.domain && cookie.path && isLive(cookie)) {
            pin(cookie); // Max-Age cookies saved by older versions would otherwise keep sliding.
            await jar.store.putCookie(cookie);
          }
        }
        return jar;
      } catch (err) {
        console.error('Unreadable cookie jar, starting empty:', err);
        await this.repo.discardCookies();
        return new CookieJar();
      }
    })().catch((err: unknown) => {
      this.jar = undefined;
      throw err;
    });
    return this.jar;
  }

  private async save(): Promise<void> {
    const cookies = await (await this.load()).store.getAllCookies();
    // Neither expired nor session cookies are written.
    await this.repo.saveCookies(cookies.filter(isLive).map((c) => c.toJSON()));
  }
}

/**
 * A persistent cookie that has not expired. `expiryTime` (not `TTL`, which ignores when a Max-Age
 * was set) also catches cookies that expired while the app was closed.
 */
function isLive(c: Cookie): boolean {
  return c.isPersistent() && (c.expiryTime() ?? Infinity) > Date.now();
}

/**
 * tough-cookie counts Max-Age from the last access, so it would slide on every send. Pins it to the
 * absolute time it expires; that is what gets saved. Returns whether the cookie changed.
 */
function pin(c: Cookie): boolean {
  if (typeof c.maxAge !== 'number') return false;
  c.expires = c.expiryDate() ?? c.expires;
  c.maxAge = null;
  return true;
}
