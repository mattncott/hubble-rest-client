import { describe, expect, it } from 'vitest';
import type { KeyValue } from './models';
import { buildQuery, buildUrl, mergeParams, splitUrl } from './url';

const kv = (key: string, value: string, extra: Partial<KeyValue> = {}): KeyValue => ({
  key,
  value,
  enabled: true,
  ...extra,
});

describe('splitUrl', () => {
  it('returns the URL unchanged and no params when there is no query', () => {
    expect(splitUrl('https://x.test/a')).toEqual({ url: 'https://x.test/a', params: [] });
  });

  it('splits the query into rows, keeping keys and values exactly as typed', () => {
    expect(splitUrl('{{base}}/a?q=a%20b&flag&empty=&=v&&x={{y}}')).toEqual({
      url: '{{base}}/a',
      params: [kv('q', 'a%20b'), kv('flag', ''), kv('empty', ''), kv('', 'v'), kv('x', '{{y}}')],
    });
  });

  it('keeps "=" inside a value', () => {
    expect(splitUrl('/a?sig=abc==').params).toEqual([kv('sig', 'abc==')]);
  });
});

describe('buildQuery / buildUrl', () => {
  it('joins enabled, non-blank rows; a row without value is written as the bare key', () => {
    const params = [
      kv('a', '1'),
      kv('off', '2', { enabled: false }),
      kv('', ''),
      kv('flag', ''),
      kv('', 'v'),
    ];
    expect(buildQuery(params)).toBe('a=1&flag&=v');
    expect(buildUrl('/x', params)).toBe('/x?a=1&flag&=v');
  });

  it('leaves the URL alone when no params apply', () => {
    expect(buildUrl('/x', [kv('off', '1', { enabled: false })])).toBe('/x');
  });

  it('round-trips with splitUrl', () => {
    const raw = 'https://x.test/p?a=1&b=two&c';
    const { url, params } = splitUrl(raw);
    expect(buildUrl(url, params)).toBe(raw);
  });
});

describe('mergeParams (URL bar → params table)', () => {
  it('replaces enabled rows in order and keeps their descriptions', () => {
    const existing = [kv('a', '1', { description: 'first' }), kv('b', '2')];
    expect(mergeParams([kv('a', '9'), kv('b', '8')], existing)).toEqual([
      kv('a', '9', { description: 'first' }),
      kv('b', '8'),
    ]);
  });

  it('keeps disabled rows where they are', () => {
    const disabled = kv('off', 'x', { enabled: false });
    expect(mergeParams([kv('a', '1'), kv('b', '2')], [kv('a', '0'), disabled])).toEqual([
      kv('a', '1'),
      disabled,
      kv('b', '2'),
    ]);
  });

  it('drops enabled rows that were removed from the URL', () => {
    expect(mergeParams([kv('a', '1')], [kv('a', '1'), kv('b', '2')])).toEqual([kv('a', '1')]);
  });
});
