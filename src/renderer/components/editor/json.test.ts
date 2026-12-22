import { describe, expect, it } from 'vitest';
import { DEFAULT_RESPONSE_SOURCE, formatTag } from '../../../shared/inline';
import { beautifyJson, findJsonError } from './json';

describe('findJsonError', () => {
  it('accepts valid JSON, blank text and {{var}} placeholders anywhere', () => {
    expect(findJsonError('{"a": [1, true, null]}')).toBeNull();
    expect(findJsonError('   ')).toBeNull();
    expect(findJsonError('{"id": {{id}}, "name": "{{ name }}"}')).toBeNull();
  });

  it('reports the message and the offset of the error', () => {
    const error = findJsonError('{"a": 1,}');
    expect(error?.message).toMatch(/JSON/);
    expect(error?.from).toBe(8);
  });

  it('points at the end when the parser gives no position', () => {
    const error = findJsonError('{"a": ');
    expect(error?.from).toBeGreaterThan(0);
  });
});

describe('beautifyJson', () => {
  it('takes time linear in the size of the body', () => {
    // A realistic request body: placeholders, strings with brackets, empty and nested containers.
    const row = '{"id":{{id}},"name":"a, {b}: [c]","tags":["x","y"],"meta":{},"price":1.50}';
    const body = (rows: number) => `[${Array.from({ length: rows }, () => row).join(',')}]`;
    const bestOfFive = (text: string): number =>
      Math.min(
        ...Array.from({ length: 5 }, () => {
          const started = performance.now();
          beautifyJson(text);
          return performance.now() - started;
        }),
      );

    const small = body(1_500);
    const large = body(24_000); // 16× the size, about 1.9 MB.
    beautifyJson(small); // Warm up the JIT so the first timing is not an outlier.
    const ratio = bestOfFive(large) / bestOfFive(small);

    // A ratio, not a time, so a slow CI machine does not matter. The linear code measures
    // 12–31× here (GC makes big inputs a bit superlinear). A quadratic version, e.g. one that
    // copies the output at every closing bracket, measured about 170× and 17 s for the large input.
    expect(ratio).toBeLessThan(64);
  }, 20_000); // About 1 s under coverage; room for slow CI runners.

  it('indents objects and arrays', () => {
    expect(beautifyJson('{"a":1,"b":[1,2],"c":{"d":null}}')).toBe(
      '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ],\n  "c": {\n    "d": null\n  }\n}',
    );
  });

  it('keeps empty containers compact', () => {
    expect(beautifyJson('{"a": { }, "b": [ ]}')).toBe('{\n  "a": {},\n  "b": []\n}');
  });

  it('keeps strings (with escapes, braces and spaces) and placeholders exactly', () => {
    expect(beautifyJson('{"s":"a, {b}: \\"c\\"","v":{{ value }}}')).toBe(
      '{\n  "s": "a, {b}: \\"c\\"",\n  "v": {{ value }}\n}',
    );
  });

  it('keeps number formatting', () => {
    expect(beautifyJson('[1.50, 1e10]')).toBe('[\n  1.50,\n  1e10\n]');
  });

  it('uses a custom indent and tolerates stray closing brackets', () => {
    expect(beautifyJson('{"a":1}', '\t')).toBe('{\n\t"a": 1\n}');
    expect(beautifyJson(']')).toBe('\n]');
  });

  it('keeps inline tags exactly, in and out of strings', () => {
    const tag = `{{${formatTag({ ...DEFAULT_RESPONSE_SOURCE, requestId: 'r', path: '$["a b"]:{x}, y' })}}}`;
    const text = `{"a":"${tag}","b":${tag},"c":[${tag}]}`;
    expect(findJsonError(text)).toBeNull();
    expect(beautifyJson(text)).toBe(
      `{\n  "a": "${tag}",\n  "b": ${tag},\n  "c": [\n    ${tag}\n  ]\n}`,
    );
  });

  it('treats a lone "{{" that is not a variable as a bracket', () => {
    expect(beautifyJson('{{}}')).toBe('{\n  {}\n}');
  });
});
