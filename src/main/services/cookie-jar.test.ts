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

  it('persists to storage and loads it back, dropping expired cookies', async () => {
    const storage = new InMemoryStorage();
    await new CookieJarService(storage).store(url('http://a.test/'), [
      'keep=1; Max-Age=3600',
      'session=2',
      'gone=3; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    ]);
    const saved = await storage.loadCookies();
    expect(saved.map((c) => c.key).sort()).toEqual(['keep', 'session']);
    expect(await new CookieJarService(storage).get(url('http://a.test/'))).toBe(
      'keep=1; session=2',
    );
  });

  it('skips stored cookies without a domain or path', async () => {
    const storage = new InMemoryStorage();
    await storage.saveCookies([
      { key: 'x', value: '1' },
      { key: 'y', value: '2', domain: 'a.test' },
      { key: 'z', value: '3', domain: 'a.test', path: '/' },
    ]);
    expect((await new CookieJarService(storage).list()).map((c) => c.name)).toEqual(['z']);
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
