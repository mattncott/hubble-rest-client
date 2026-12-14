import { describe, expect, it } from 'vitest';
import { formatBytes, formatMs, isJsonType, prettyJson, statusClass } from './format';

describe('response formatting', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [5 * 1024 * 1024, '5.0 MB'],
  ])('formatBytes(%i) = %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });

  it('formats milliseconds and seconds', () => {
    expect(formatMs(999)).toBe('999 ms');
    expect(formatMs(1234)).toBe('1.23 s');
  });

  it.each([
    [200, undefined, '2xx'],
    [301, undefined, '3xx'],
    [404, undefined, '4xx'],
    [503, undefined, '5xx'],
    [101, undefined, 'error'],
    [0, 'refused', 'error'],
    [200, '', 'error'],
  ])('statusClass(%i, %s) = %s', (status, error, cls) => {
    expect(statusClass(status, error)).toBe(cls);
  });

  it('pretty-prints JSON and returns null for anything else', () => {
    expect(prettyJson('{"a":[1]}')).toBe('{\n  "a": [\n    1\n  ]\n}');
    expect(prettyJson('<html>')).toBeNull();
  });

  it('keeps big integers and number formatting exactly (no JSON.parse round-trip)', () => {
    expect(prettyJson('{"id":1977123456789012345,"price":1.50}')).toBe(
      '{\n  "id": 1977123456789012345,\n  "price": 1.50\n}',
    );
  });

  it('recognises JSON content types', () => {
    expect(isJsonType('application/json; charset=utf-8')).toBe(true);
    expect(isJsonType('application/problem+json')).toBe(true);
    expect(isJsonType('text/plain')).toBe(false);
    expect(isJsonType('application/jsonl')).toBe(false);
  });
});
