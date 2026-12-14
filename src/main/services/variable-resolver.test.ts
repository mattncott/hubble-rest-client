import { describe, expect, it } from 'vitest';
import { makeRequest, variable } from '../../../test/support/builders';
import type { KeyValue } from '../../shared/models';
import type { VariableScope } from '../../shared/variables';
import { VariableResolver } from './variable-resolver';

const scopes: VariableScope[] = [
  { name: 'Project', variables: [variable('host', 'api.test'), variable('id', '42')] },
  { name: 'Env', variables: [variable('token', 'secret-token'), variable('id', 'env-id')] },
];
const row = (key: string, value: string, enabled = true): KeyValue => ({ key, value, enabled });

describe('VariableResolver.resolveRequest', () => {
  const resolver = new VariableResolver();

  it('resolves the URL, params, headers, bearer token and JSON body', () => {
    const { request, unresolved } = resolver.resolveRequest(
      makeRequest({
        url: 'https://{{host}}/items/{{id}}',
        params: [row('q', '{{id}}')],
        headers: [row('X-{{id}}', '{{token}}')],
        auth: { type: 'bearer', token: '{{token}}' },
        body: { type: 'json', text: '{"id": "{{id}}"}' },
      }),
      scopes,
    );
    expect(request.url).toBe('https://api.test/items/42');
    expect(request.params).toEqual([row('q', '42')]);
    expect(request.headers).toEqual([row('X-42', 'secret-token')]);
    expect(request.auth).toEqual({ type: 'bearer', token: 'secret-token' });
    expect(request.body).toEqual({ type: 'json', text: '{"id": "42"}' });
    expect(unresolved).toEqual([]);
  });

  it('resolves form field values', () => {
    const { request } = resolver.resolveRequest(
      makeRequest({ body: { type: 'form-urlencoded', fields: [row('{{id}}', '{{host}}')] } }),
      scopes,
    );
    expect(request.body).toEqual({ type: 'form-urlencoded', fields: [row('42', 'api.test')] });
  });

  it('leaves disabled rows, non-bearer auth and other bodies untouched', () => {
    const original = makeRequest({
      params: [row('p', '{{missing}}', false)],
      body: { type: 'unsupported', original: { raw: '{{id}}' } },
    });
    const { request, unresolved } = resolver.resolveRequest(original, scopes);
    expect(request.params).toEqual(original.params);
    expect(request.auth).toBe(original.auth);
    expect(request.body).toBe(original.body);
    expect(unresolved).toEqual([]);
  });

  it('lists each unresolved name once, across every part of the request', () => {
    const { unresolved } = resolver.resolveRequest(
      makeRequest({
        url: '{{base}}/{{base}}',
        headers: [row('h', '{{nope}}')],
        auth: { type: 'bearer', token: '{{base}}' },
      }),
      scopes,
    );
    expect(unresolved.sort()).toEqual(['base', 'nope']);
  });

  it('does not mutate the input request', () => {
    const original = makeRequest({ url: '{{host}}' });
    resolver.resolveRequest(original, scopes);
    expect(original.url).toBe('{{host}}');
  });
});
