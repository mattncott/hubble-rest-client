import { describe, expect, it } from 'vitest';
import { makeRequest, variable } from '../../../test/support/builders';
import type { Auth, Body, KeyValue } from '../../shared/models';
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

  it('resolves every auth field', () => {
    const resolve = (auth: Auth) =>
      resolver.resolveRequest(makeRequest({ auth }), scopes).request.auth;
    expect(resolve({ type: 'basic', username: '{{id}}', password: '{{token}}' })).toEqual({
      type: 'basic',
      username: '42',
      password: 'secret-token',
    });
    expect(resolve({ type: 'apikey', key: 'k{{id}}', value: '{{token}}', addTo: 'query' })).toEqual(
      { type: 'apikey', key: 'k42', value: 'secret-token', addTo: 'query' },
    );
    const oauth = resolve({
      type: 'oauth2',
      grantType: 'client_credentials',
      accessTokenUrl: 'https://{{host}}/t',
      authUrl: '{{host}}',
      clientId: '{{id}}',
      clientSecret: '{{token}}',
      scope: '{{id}}',
      redirectUri: '{{host}}',
      clientAuth: 'header',
      accessToken: '{{token}}',
      refreshToken: '{{id}}',
      expiresAt: null,
      headerPrefix: '{{id}}',
    });
    expect(oauth).toMatchObject({
      accessTokenUrl: 'https://api.test/t',
      authUrl: 'api.test',
      clientId: '42',
      clientSecret: 'secret-token',
      scope: '42',
      redirectUri: 'api.test',
      accessToken: 'secret-token',
      refreshToken: '42',
      headerPrefix: '42',
    });
  });

  it('resolves raw text, GraphQL and multipart text values, never file paths', () => {
    const body = (b: Body) =>
      resolver.resolveRequest(makeRequest({ body: b }), scopes).request.body;
    expect(body({ type: 'raw', language: 'xml', text: '<{{id}}/>' })).toEqual({
      type: 'raw',
      language: 'xml',
      text: '<42/>',
    });
    expect(body({ type: 'graphql', query: '{{id}}', variables: '{"h":"{{host}}"}' })).toEqual({
      type: 'graphql',
      query: '42',
      variables: '{"h":"api.test"}',
    });
    expect(
      body({
        type: 'multipart',
        fields: [
          { key: '{{id}}', value: '{{host}}', kind: 'text', enabled: true },
          { key: 'f', value: '/{{id}}', kind: 'file', enabled: true },
          { key: 'off', value: '{{id}}', kind: 'text', enabled: false },
        ],
      }),
    ).toEqual({
      type: 'multipart',
      fields: [
        { key: '42', value: 'api.test', kind: 'text', enabled: true },
        { key: 'f', value: '/{{id}}', kind: 'file', enabled: true },
        { key: 'off', value: '{{id}}', kind: 'text', enabled: false },
      ],
    });
    const binary: Body = { type: 'binary', filePath: '{{id}}' };
    expect(body(binary)).toBe(binary);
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
