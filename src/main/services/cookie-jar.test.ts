import { describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../../../test/support/in-memory-storage';
import { CookieJarService } from './cookie-jar';

const url = (href: string) => new URL(href);

describe('CookieJarService', () => {
  it('stores Set-Cookie and sends matching cookies by domain and path', async () => {
    const jar = new CookieJarService(new InMemoryStorage());
    await jar.store(url('https://api.acme.io/v1/login'), [
      'sid=abc; Path=/; Secure; HttpOnly',
      'scoped=1; Path=/v1',
      'wide=2; Domain=acme.io; Path=/',
    ]);
    expect(await jar.get(url('https://api.acme.io/v1/x'))).toBe('scoped=1; sid=abc; wide=2');
    expect(await jar.get(url('https://www.acme.io/'))).toBe('wide=2');
    expect(await jar.get(url('http://api.acme.io/'))).toBe('wide=2'); // Secure: https only.
    expect(await jar.get(url('https://other.test/'))).toBe('');
  });

  it('rejects cookies for a public suffix and ignores garbage', async () => {
    const jar = new CookieJarService(new InMemoryStorage());
    await jar.store(url('https://evil.co.uk/'), ['x=1; Domain=co.uk', ';;;']);
    expect(await jar.get(url('https://victim.co.uk/'))).toBe('');
  });

  it('persists to storage and loads it back, dropping expired and session cookies', async () => {
    const storage = new InMemoryStorage();
    await new CookieJarService(storage).store(url('http://a.test/'), [
      'keep=1; Max-Age=3600',
      'session=2',
      'gone=3; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ]);
    const saved = await storage.loadCookies();
    expect(saved.map((c) => c.key)).toEqual(['keep']);
    expect(await new CookieJarService(storage).get(url('http://a.test/'))).toBe('keep=1');
  });

  it('keeps session cookies for this session only, ignoring any found in storage', async () => {
    const storage = new InMemoryStorage();
    const expires = new Date(Date.now() + 60_000).toISOString();
    await storage.saveCookies([
      { key: 'old', value: '1', domain: 'a.test', path: '/' }, // Saved by an older version.
      { key: 'kept', value: '2', domain: 'a.test', path: '/', expires },
    ]);
    const jar = new CookieJarService(storage);
    await jar.store(url('http://a.test/'), ['now=3']);
    expect(await jar.get(url('http://a.test/'))).toBe('kept=2; now=3');
    expect(await new CookieJarService(storage).get(url('http://a.test/'))).toBe('kept=2');
  });

  it('skips stored cookies without a domain or path', async () => {
    const storage = new InMemoryStorage();
    const expires = new Date(Date.now() + 60_000).toISOString();
    await storage.saveCookies([
      { key: 'x', value: '1', expires },
      { key: 'y', value: '2', domain: 'a.test', expires },
      { key: 'z', value: '3', domain: 'a.test', path: '/', expires },
    ]);
    expect((await new CookieJarService(storage).list()).map((c) => c.name)).toEqual(['z']);
  });

  it('never lists, sends or saves again a stored cookie that has expired since', async () => {
    const storage = new InMemoryStorage();
    await storage.saveCookies([
      { key: 'old', value: '1', domain: 'a.test', path: '/', expires: '2000-01-01T00:00:00.000Z' },
      { key: 'zero', value: '2', domain: 'a.test', path: '/', maxAge: 0 },
      // Max-Age=60, set two hours ago: TTL() alone would still call this live.
      {
        key: 'aged',
        value: '5',
        domain: 'a.test',
        path: '/',
        maxAge: 60,
        creation: new Date(Date.now() - 7_200_000).toISOString(),
        lastAccessed: new Date(Date.now() - 7_200_000).toISOString(),
      },
      {
        key: 'live',
        value: '3',
        domain: 'a.test',
        path: '/',
        expires: new Date(Date.now() + 60_000).toISOString(),
      },
    ]);
    const jar = new CookieJarService(storage);
    expect((await jar.list()).map((c) => c.name)).toEqual(['live']);
    expect(await jar.get(url('http://a.test/'))).toBe('live=3');
    await jar.store(url('http://a.test/'), ['new=4; Max-Age=60']);
    expect((await storage.loadCookies()).map((c) => c.key).sort()).toEqual(['live', 'new']);
  });

  it('Max-Age=0 deletes a stored persistent cookie and a session cookie alike', async () => {
    const storage = new InMemoryStorage();
    const jar = new CookieJarService(storage);
    await jar.store(url('http://a.test/'), ['p=1; Max-Age=3600', 's=2']);
    await jar.store(url('http://a.test/'), ['p=x; Max-Age=0', 's=x; Max-Age=0']);
    expect(await jar.get(url('http://a.test/'))).toBe('');
    expect(await jar.list()).toEqual([]);
    expect(await storage.loadCookies()).toEqual([]);
    expect(await new CookieJarService(storage).get(url('http://a.test/'))).toBe('');
  });

  it('pins Max-Age to an absolute expiry that neither sending nor listing extends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const t0 = new Date('2026-06-01T00:00:00.000Z');
      vi.setSystemTime(t0);
      const storage = new InMemoryStorage();
      const jar = new CookieJarService(storage);
      await jar.store(url('http://a.test/'), ['m=1; Max-Age=60']);
      const expires = new Date(t0.getTime() + 60_000).toISOString();
      const [saved] = await storage.loadCookies();
      expect(saved).toMatchObject({ key: 'm', expires });
      expect(saved).not.toHaveProperty('maxAge');

      vi.setSystemTime(t0.getTime() + 30_000);
      expect(await jar.get(url('http://a.test/'))).toBe('m=1'); // An access.
      expect((await jar.list())[0]?.expires).toBe(expires);
      vi.setSystemTime(t0.getTime() + 70_000); // Past the pinned time, not 30 s + 60 s.
      expect(await jar.get(url('http://a.test/'))).toBe('');
      expect(await jar.list()).toEqual([]);
      expect(await new CookieJarService(storage).get(url('http://a.test/'))).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pins a Max-Age cookie saved by an older version when it loads', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const t0 = new Date('2026-06-01T00:00:00.000Z');
      vi.setSystemTime(t0);
      const storage = new InMemoryStorage();
      const at = t0.toISOString();
      await storage.saveCookies([
        {
          key: 'm',
          value: '1',
          domain: 'a.test',
          path: '/',
          maxAge: 60,
          creation: at,
          lastAccessed: at,
        },
      ]);
      const jar = new CookieJarService(storage);
      vi.setSystemTime(t0.getTime() + 30_000);
      expect(await jar.get(url('http://a.test/'))).toBe('m=1'); // An access.
      vi.setSystemTime(t0.getTime() + 70_000);
      expect(await jar.get(url('http://a.test/'))).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists without values, deletes one and clears all', async () => {
    const jar = new CookieJarService(new InMemoryStorage());
    await jar.store(url('https://a.test/p'), ['a=secret; Path=/; Max-Age=60; Secure', 'b=2']);
    const list = await jar.list();
    expect(list).toContainEqual({
      domain: 'a.test',
      path: '/',
      name: 'a',
      expires: expect.any(String) as string,
      secure: true,
      httpOnly: false,
    });
    expect(list.find((c) => c.name === 'b')?.expires).toBeNull();
    expect(JSON.stringify(list)).not.toContain('secret');
    await jar.delete('a.test', '/', 'a');
    expect((await jar.list()).map((c) => c.name)).toEqual(['b']);
    await jar.clear();
    expect(await jar.list()).toEqual([]);
  });

  it('never throws when storing fails', async () => {
    const storage = new InMemoryStorage();
    vi.spyOn(storage, 'saveCookies').mockRejectedValue(new Error('disk'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(
      new CookieJarService(storage).store(url('http://a.test/'), ['a=1']),
    ).resolves.toBeUndefined();
  });

  it('does not cache a load that failed and could not be recovered', async () => {
    const storage = new InMemoryStorage();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(storage, 'loadCookies').mockRejectedValueOnce(new Error('undecryptable'));
    vi.spyOn(storage, 'discardCookies').mockRejectedValueOnce(new Error('locked'));
    const jar = new CookieJarService(storage);
    await expect(jar.list()).rejects.toThrow('locked');
    await jar.store(url('http://a.test/'), ['a=1']);
    expect(await jar.get(url('http://a.test/'))).toBe('a=1');
  });
});
