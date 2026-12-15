import { Cookie, CookieJar } from 'tough-cookie';
import type { CookieInfo } from '../../shared/models';
import type { CookieHooks } from './http-transport';
import type { CookieRepository } from './storage/types';

/**
 * The persistent cookie jar. tough-cookie does the domain/path/public-suffix matching;
 * the jar is loaded from storage on first use and saved after every change.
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
      for (const header of setCookie) await jar.setCookie(header, url.href, { ignoreError: true });
      await this.save();
    } catch (err) {
      console.error('Could not store cookies:', err);
    }
  }

  async list(): Promise<CookieInfo[]> {
    const cookies = await (await this.load()).store.getAllCookies();
    return cookies.map((c) => {
      const ttl = c.TTL();
      return {
        // Stored cookies always have a domain and path (load() skips any without).
        domain: String(c.domain),
        path: String(c.path),
        name: c.key,
        expires: ttl === Infinity ? null : new Date(Date.now() + ttl).toISOString(),
        secure: c.secure,
        httpOnly: c.httpOnly,
      };
    });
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
          if (cookie?.domain && cookie.path) await jar.store.putCookie(cookie);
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
    // Expired cookies are dropped; session cookies (no expiry) are kept like a browser profile.
    await this.repo.saveCookies(cookies.filter((c) => c.TTL() > 0).map((c) => c.toJSON()));
  }
}
