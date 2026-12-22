import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RESPONSE_SOURCE,
  formatTag,
  friendlyText,
  parseTag,
  postmanName,
  remapTags,
  responseTags,
  tagErrorLabel,
  tagLabel,
  unresolvedLabel,
} from './inline';
import { GENERATOR_TYPES, type ResponseSource, type VariableSource } from './models';
import { buildUrl, mergeParams, splitUrl } from './url';
import { resolveTemplate } from './variables';

const response = (patch: Partial<ResponseSource> = {}): ResponseSource => ({
  ...DEFAULT_RESPONSE_SOURCE,
  requestId: 'abc',
  ...patch,
});
const HOSTILE = [
  `}}{{x}} "q" 'a' &a=b?c#d %41 %zz \\ \n\t é 🎉`,
  '$..["a b"][*]',
  ' leading and trailing ',
  '{{$uuid}}',
];

describe('parseTag and formatTag', () => {
  it('round-trips every generator and leaves out defaults', () => {
    for (const generator of GENERATOR_TYPES) {
      const source: VariableSource = { kind: 'generated', generator };
      expect(formatTag(source)).toBe(`$${generator}`);
      expect(parseTag(formatTag(source))).toEqual(source);
    }
    expect(formatTag(response())).toBe('$response requestId:abc');
    expect(formatTag(DEFAULT_RESPONSE_SOURCE)).toBe('$response');
    expect(parseTag('$response')).toEqual(DEFAULT_RESPONSE_SOURCE);
  });

  it('writes and reads arguments', () => {
    const date: VariableSource = {
      kind: 'generated',
      generator: 'datetime',
      format: 'yyyy-MM-dd HH:mm',
      utc: false,
      offset: -1,
      offsetUnit: 'days',
    };
    const text = '$datetime format:yyyy-MM-dd%20HH%3Amm utc:false offset:-1 offsetUnit:days';
    expect(formatTag(date)).toBe(text);
    expect(parseTag(text)).toEqual(date);
    expect(parseTag('$integer min:-5 max:5')).toMatchObject({ min: -5, max: 5 });
    expect(
      parseTag(
        '$response requestId:abc from:body path:%24.id policy:expired maxAge:5 maxAgeUnit:minutes',
      ),
    ).toEqual(response({ path: '$.id' }));
    const header = response({ from: 'header', path: '', policy: 'never', maxAge: 0 });
    expect(parseTag(formatTag(header))).toEqual(header);
  });

  it.each(HOSTILE)('keeps hostile text safe: %j', (path) => {
    const tag = `{{${formatTag(response({ path }))}}}`;
    expect(parseTag(tag.slice(2, -2))).toEqual(response({ path }));
    expect(tag.slice(2, -2)).not.toMatch(/[{}"'&?=#\n\\]/);
    expect(JSON.parse(`"${tag}"`)).toBe(tag);
    expect(responseTags(`a${tag}b`)).toHaveLength(1);

    const url = `http://x/${tag}?${tag}=${tag}&b=${tag}`;
    const { url: base, params } = splitUrl(url);
    expect(params.map((p) => [p.key, p.value])).toEqual([
      [tag, tag],
      ['b', tag],
    ]);
    expect(buildUrl(base, params)).toBe(url);
    expect(buildUrl(base, mergeParams(params, params))).toBe(url);
  });

  it('replaces lone surrogates instead of throwing', () => {
    expect(parseTag(formatTag(response({ path: 'a\uD800b' })))).toEqual(
      response({ path: 'a\uFFFDb' }),
    );
  });

  it.each([
    'firstName',
    '$nope',
    '$',
    '$__proto__',
    '$response path:%zz',
    '$response path:%E0%A4',
    '$response requestId:../etc',
    '$response policy:sometimes',
    '$response maxAge:-1',
    '$response maxAge:1.5',
    '$response maxAge:',
    '$response path:a path:b',
    '$response kind:generated',
    '$response constructor:x',
    '$response abc',
    '$integer min:99999999999999',
    '$datetime utc:maybe',
    '$firstName min:1',
    `$response path:${'a'.repeat(1001)}`,
  ])('rejects %s', (text) => {
    expect(parseTag(text)).toBeUndefined();
  });

  it('accepts Postman names as aliases, both ways', () => {
    expect(parseTag('$guid')).toEqual({ kind: 'generated', generator: 'uuid' });
    expect(parseTag('$randomInt')).toEqual({ kind: 'generated', generator: 'integer' });
    expect(parseTag('$isoTimestamp')).toEqual({ kind: 'generated', generator: 'datetime' });
    for (const generator of GENERATOR_TYPES) {
      const name = postmanName({ kind: 'generated', generator });
      if (name) expect(parseTag(name)).toEqual({ kind: 'generated', generator });
    }
    expect(postmanName({ kind: 'generated', generator: 'integer', max: 9 })).toBeUndefined();
    expect(postmanName(response())).toBeUndefined();
  });
});

describe('labels', () => {
  const names = (id: string) => (id === 'abc' ? 'Create User' : undefined);

  it('describes tags in friendly words', () => {
    expect(tagLabel({ kind: 'generated', generator: 'firstName' }, names)).toBe(
      'Generated ⇒ First name',
    );
    expect(tagLabel(response({ path: '$.id' }), names)).toBe('Response ⇒ Create User → $.id');
    expect(tagLabel(response({ requestId: 'x' }), names)).toBe('Response ⇒ deleted request → $');
    expect(tagLabel(response({ requestId: '', from: 'header', path: '' }), names)).toBe(
      'Response ⇒ choose a request → header ?',
    );
    expect(tagErrorLabel(response({ path: '$.id' }), 'Create User')).toBe(
      'From response "Create User" → $.id',
    );
  });

  it('replaces tags in plain text and keeps everything else', () => {
    expect(friendlyText('http://{{host}}/{{$response requestId:abc}}/{{$nope}}', names)).toBe(
      'http://{{host}}/{{Response ⇒ Create User → $}}/{{$nope}}',
    );
    expect(unresolvedLabel('host', names)).toBe('host');
    expect(unresolvedLabel('$nope', names)).toBe('$nope');
    expect(unresolvedLabel('$firstName', names)).toBe('Generated ⇒ First name');
    expect(unresolvedLabel('$response path:%zz', names)).toBe('$response … (not a valid tag)');
  });
});

describe('resolveTemplate and remapTags', () => {
  it('asks for an inline value per occurrence, uses it as-is, and lets a variable win', () => {
    let n = 0;
    const inline = (name: string) => (name === '$word' ? `{{x}}${++n}` : undefined);
    const x = { key: 'x', value: '{{$word}}', enabled: true, secret: false };
    const scopes = [{ name: 'P', variables: [x] }];
    const missing = new Set<string>();
    expect(resolveTemplate('{{$word}} {{x}} {{$no}}', scopes, missing, undefined, inline)).toBe(
      '{{x}}1 {{x}}2 {{$no}}',
    );
    expect([...missing]).toEqual(['$no']);
    const own = [{ name: 'P', variables: [{ ...x, key: '$word', value: 'mine' }] }];
    expect(resolveTemplate('{{$word}}', own, missing, undefined, inline)).toBe('mine');
  });

  it('points only copied sources at the copy', () => {
    const ids = new Map([['abc', 'new']]);
    expect(
      remapTags('{{$response requestId:abc path:x}} {{$response requestId:z}} {{abc}}', ids),
    ).toBe('{{$response requestId:new path:x}} {{$response requestId:z}} {{abc}}');
  });
});
