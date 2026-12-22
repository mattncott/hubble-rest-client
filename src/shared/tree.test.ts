import { describe, expect, it } from 'vitest';
import { makeFolder, makeProject, makeRequest, variable } from '../../test/support/builders';
import type { Auth, Body, TreeItem } from './models';
import {
  cloneWithNewIds,
  copyProject,
  countRequests,
  findItem,
  findParentId,
  findRequest,
  forEachRequest,
  insertItem,
  isWithin,
  newId,
  removeItem,
  updateItem,
} from './tree';

function sample() {
  const deep = makeRequest({ name: 'deep' });
  const inner = makeFolder([deep], { name: 'inner' });
  const outer = makeFolder([inner], { name: 'outer' });
  const top = makeRequest({ name: 'top' });
  return { deep, inner, outer, top, items: [outer, top] as TreeItem[] };
}

describe('tree helpers', () => {
  it('newId returns distinct UUIDs', () => {
    expect(newId()).not.toBe(newId());
    expect(newId()).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('finds items, requests and parents at any depth', () => {
    const { deep, inner, outer, top, items } = sample();
    expect(findItem(items, deep.id)).toBe(deep);
    expect(findItem(items, 'nope')).toBeUndefined();
    expect(findRequest(items, deep.id)).toBe(deep);
    expect(findRequest(items, inner.id)).toBeUndefined();
    expect(findParentId(items, deep.id)).toBe(inner.id);
    expect(findParentId(items, outer.id)).toBeNull();
    expect(findParentId(items, top.id)).toBeNull();
    expect(findParentId(items, 'nope')).toBeUndefined();
  });

  it('updateItem and removeItem return new trees without touching the input', () => {
    const { deep, items } = sample();
    const renamed = updateItem(items, deep.id, (i) => ({ ...i, name: 'renamed' }));
    expect(findItem(renamed, deep.id)?.name).toBe('renamed');
    expect(deep.name).toBe('deep');

    const removed = removeItem(items, deep.id);
    expect(findItem(removed, deep.id)).toBeUndefined();
    expect(countRequests(items)).toBe(2);
  });

  it('insertItem appends, inserts after a sibling, and targets nested folders', () => {
    const { inner, top, items } = sample();
    const a = makeRequest({ name: 'a' });
    expect(insertItem(items, null, a).at(-1)).toBe(a);
    expect(insertItem(items, null, a, items[0]?.id)[1]).toBe(a);
    expect(insertItem(items, null, a, 'unknown').at(-1)).toBe(a);

    const nested = insertItem(items, inner.id, a);
    expect(findParentId(nested, a.id)).toBe(inner.id);
    expect(findItem(nested, top.id)).toBe(top);
  });

  it('isWithin is true for the item itself and its descendants only', () => {
    const { deep, inner, outer, top, items } = sample();
    expect(isWithin(items, outer.id, outer.id)).toBe(true);
    expect(isWithin(items, outer.id, deep.id)).toBe(true);
    expect(isWithin(items, inner.id, outer.id)).toBe(false);
    expect(isWithin(items, top.id, deep.id)).toBe(false);
  });

  it('forEachRequest visits every request with its folder path', () => {
    const { items } = sample();
    const seen: string[] = [];
    forEachRequest(items, (r, path) => seen.push([...path.map((f) => f.name), r.name].join('/')));
    expect(seen).toEqual(['outer/inner/deep', 'top']);
  });

  it('cloneWithNewIds gives every descendant a fresh id and deep-copies requests', () => {
    const { outer, deep } = sample();
    const clone = cloneWithNewIds(outer);
    const clonedDeep = (clone.items[0] as typeof outer).items[0];
    expect(clone.id).not.toBe(outer.id);
    expect(clonedDeep?.id).not.toBe(deep.id);
    expect(clonedDeep?.name).toBe('deep');

    const request = makeRequest({ headers: [{ key: 'a', value: 'b', enabled: true }] });
    const copy = cloneWithNewIds(request);
    copy.headers.push({ key: 'c', value: 'd', enabled: true });
    expect(request.headers).toHaveLength(1);
  });

  it('copyProject renames and re-ids the project and its items', () => {
    const { items, deep } = sample();
    const project = makeProject({ name: 'API', items });
    const copy = copyProject(project, '2026-02-02T00:00:00.000Z');
    expect(copy).toMatchObject({
      name: 'API (copy)',
      createdAt: '2026-02-02T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
    });
    expect(copy.id).not.toBe(project.id);
    expect(findItem(copy.items, deep.id)).toBeUndefined();
    expect(countRequests(copy.items)).toBe(2);
  });

  it('copyProject points tags in every templated field at the copied requests', () => {
    const tag = '{{$response requestId:src path:%24.id}}';
    const row = { key: tag, value: tag, enabled: false };
    const auths: Auth[] = [
      { type: 'bearer', token: tag, prefix: tag },
      { type: 'basic', username: tag, password: tag },
      { type: 'apikey', key: tag, value: tag, addTo: 'query' },
      {
        type: 'oauth2',
        grantType: 'authorization_code',
        clientAuth: 'header',
        accessTokenUrl: tag,
        authUrl: tag,
        clientId: tag,
        clientSecret: tag,
        scope: tag,
        redirectUri: tag,
        accessToken: tag,
        refreshToken: tag,
        expiresAt: null,
        headerPrefix: tag,
      },
    ];
    const bodies: Body[] = [
      { type: 'json', text: tag },
      { type: 'graphql', query: tag, variables: tag },
      { type: 'form-urlencoded', fields: [row] },
      { type: 'multipart', fields: [{ ...row, kind: 'text' }] },
    ];
    const users = [
      ...auths.map((auth) => makeRequest({ url: tag, params: [row], headers: [row], auth })),
      ...bodies.map((body) => makeRequest({ body })),
    ];
    const project = makeProject({
      items: [makeRequest({ id: 'src' }), makeFolder(users)],
      variables: [variable('v', tag)],
    });
    const copy = copyProject(project, '2026-02-02T00:00:00.000Z');
    const text = JSON.stringify(copy);
    expect(text).not.toContain('requestId:src');
    const count = (s: string, part: string) => s.split(part).length - 1;
    expect(count(text, `requestId:${copy.items[0]?.id ?? ''} path`)).toBe(
      count(JSON.stringify(project), 'requestId:src'),
    );
  });

  it('copyProject points from-response variables at the copied requests', () => {
    const { items, deep } = sample();
    const response = (requestId: string) =>
      ({
        kind: 'response',
        requestId,
        from: 'body',
        path: '$.id',
        policy: 'always',
        maxAge: 0,
        maxAgeUnit: 'seconds',
      }) as const;
    const project = makeProject({
      items,
      variables: [
        variable('mine', '', { source: response(deep.id) }),
        variable('elsewhere', '', { source: response('other-project-request') }),
        variable('gen', '', { source: { kind: 'generated', generator: 'uuid' } }),
        variable('plain', 'x'),
      ],
    });
    const copy = copyProject(project, '2026-02-02T00:00:00.000Z');
    const [mine, elsewhere, gen, plain] = copy.variables;
    const copiedId = mine?.source?.kind === 'response' ? mine.source.requestId : '';
    expect(copiedId).not.toBe(deep.id);
    expect(findRequest(copy.items, copiedId)?.name).toBe('deep');
    expect(elsewhere).toEqual(project.variables[1]);
    expect(gen).toEqual(project.variables[2]);
    expect(plain).toEqual(project.variables[3]);
    // The original is untouched.
    expect(project.variables[0]?.source).toMatchObject({ requestId: deep.id });
  });
});
