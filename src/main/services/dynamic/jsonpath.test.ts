import { describe, expect, it } from 'vitest';
import { MAX_JSONPATH_NODES, parseJsonPath, queryJsonPath, stringifyValue } from './jsonpath';

const doc = {
  id: 7,
  'odd key': 'x',
  "it's": 'q',
  users: [
    { name: 'Ada', tags: ['a'] },
    { name: 'Alan', address: { city: 'Leeds' } },
  ],
  nested: { name: 'deep' },
};

describe('queryJsonPath', () => {
  it.each([
    ['$', [doc]],
    ['$.id', [7]],
    ["$['odd key']", ['x']],
    ['$["it\'s"]', ['q']],
    ["$['it\\'s']", ['q']],
    ['$.users[0].name', ['Ada']],
    ['$.users[-1].name', ['Alan']],
    ['$.users[ 5 ].name', []],
    ['$.users[*].name', ['Ada', 'Alan']],
    ['$.users.*.name', ['Ada', 'Alan']],
    ['$..name', ['Ada', 'Alan', 'deep']],
    ['$..city', ['Leeds']],
    ['$..[0]', [{ name: 'Ada', tags: ['a'] }, 'a']],
    ['$.id.name', []],
    ['$.users.name', []],
    ['$.nested[0]', []],
  ])('%s', (path, expected) => {
    expect(queryJsonPath(doc, path)).toEqual(expected);
  });

  it('only follows own properties', () => {
    expect(queryJsonPath({}, '$.constructor')).toEqual([]);
    expect(queryJsonPath({}, "$['__proto__']")).toEqual([]);
    expect(queryJsonPath([1], '$.length')).toEqual([]);
  });

  it.each(['id', '$.', '$..', '$[?(@.id)]', '$.a[', '$ a', '$[1:2]'])(
    'rejects unsupported path %s',
    (path) => {
      expect(() => parseJsonPath(path)).toThrow(/JSONPath/);
    },
  );
});

describe('stringifyValue', () => {
  it('keeps strings and writes everything else as JSON', () => {
    expect(stringifyValue('a')).toBe('a');
    expect(stringifyValue(1)).toBe('1');
    expect(stringifyValue(null)).toBe('null');
    expect(stringifyValue({ a: [true] })).toBe('{"a":[true]}');
  });
});

describe('queryJsonPath edge cases', () => {
  it.each(['', '$[', "$['a'", '$["a]', '$[abc]', '$[1e3]', '$.a b', '$a', '$.a]', '$[]'])(
    'rejects malformed path %j',
    (path) => {
      expect(() => parseJsonPath(path)).toThrow(/JSONPath/);
    },
  );

  it('treats an index beyond any array as no match', () => {
    expect(queryJsonPath([1, 2], '$[99999999999999999999999]')).toEqual([]);
    expect(queryJsonPath([1, 2], '$[-3]')).toEqual([]);
    expect(queryJsonPath([1, 2], '$[-0]')).toEqual([1]);
  });

  it('reads keys containing dots, quotes, brackets and spaces only in brackets', () => {
    const odd = { 'a.b': 1, 'a"b': 2, 'x[0]': 3, a: { b: 'nested' } };
    expect(queryJsonPath(odd, "$['a.b']")).toEqual([1]);
    expect(queryJsonPath(odd, '$.a.b')).toEqual(['nested']);
    expect(queryJsonPath(odd, '$["a\\"b"]')).toEqual([2]);
    expect(queryJsonPath(odd, "$['x[0]']")).toEqual([3]);
  });

  it('returns a JSON "__proto__" key as data but never walks the prototype chain', () => {
    const parsed = JSON.parse('{"__proto__":{"polluted":true},"a":{}}') as unknown;
    expect(queryJsonPath(parsed, '$.__proto__.polluted')).toEqual([true]);
    expect(queryJsonPath(parsed, '$.a.constructor')).toEqual([]);
    expect(queryJsonPath(parsed, '$.a.__proto__')).toEqual([]);
    expect(queryJsonPath(parsed, "$..['prototype']")).toEqual([]);
    expect(queryJsonPath('text', '$.length')).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('handles an array at the root, and scalar roots', () => {
    expect(queryJsonPath([{ id: 1 }, { id: 2 }], '$[*].id')).toEqual([1, 2]);
    expect(queryJsonPath([{ id: 1 }, { id: 2 }], '$..id')).toEqual([1, 2]);
    expect(queryJsonPath(5, '$')).toEqual([5]);
    expect(queryJsonPath(5, '$.*')).toEqual([]);
  });

  it('keeps falsy matches (null, false, 0, empty string) as matches', () => {
    const falsy = { n: null, f: false, z: 0, e: '' };
    for (const key of Object.keys(falsy)) {
      expect(queryJsonPath(falsy, `$.${key}`)).toHaveLength(1);
    }
    expect(queryJsonPath(falsy, '$.*').map(stringifyValue)).toEqual(['null', 'false', '0', '']);
  });

  it('descends large documents quickly, and fails cleanly (not a crash) on absurd nesting', () => {
    const big = { items: Array.from({ length: 20_000 }, (_, i) => ({ id: i, tags: [i] })) };
    const started = performance.now();
    expect(queryJsonPath(big, '$..id')).toHaveLength(20_000);
    expect(performance.now() - started).toBeLessThan(2000);

    const deep = JSON.parse('['.repeat(1000) + '7' + ']'.repeat(1000)) as unknown;
    expect(queryJsonPath(deep, '$..*').at(-1)).toBe(7);
    // The walk is iterative: nesting far deeper than the call stack allows still works.
    const absurd = JSON.parse('['.repeat(30_000) + '8' + ']'.repeat(30_000)) as unknown;
    expect(queryJsonPath(absurd, '$..*').at(-1)).toBe(8);
  });

  it('stops a query that visits too many nodes, quickly', () => {
    // Nested arrays (parsed, so no shared objects): without the budget this took seconds.
    let nested: unknown = [1, 2];
    for (let i = 0; i < 12; i++) nested = [nested, nested, i];
    const doc = JSON.parse(JSON.stringify(nested)) as unknown;
    const started = performance.now();
    try {
      queryJsonPath(doc, '$..*..*..*..*..*');
    } catch (err) {
      expect(err).toEqual(new Error('JSONPath is too expensive'));
    }
    expect(performance.now() - started).toBeLessThan(500);
    const wide = Array.from({ length: MAX_JSONPATH_NODES }, (_, i) => i);
    expect(() => queryJsonPath(wide, '$..*')).toThrow('JSONPath is too expensive');
    expect(() => queryJsonPath(wide, '$[*]')).not.toThrow();
  });
});
