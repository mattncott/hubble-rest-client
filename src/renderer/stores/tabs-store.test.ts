import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../test/support/builders';
import {
  installFakeApi,
  okResponse,
  resetStores,
  type FakeApi,
} from '../../../test/support/renderer';
import type { RequestDefinition, ResponseResult } from '../../shared/models';
import { findRequest } from '../../shared/tree';
import { copyAsCurl, useTabs } from './tabs-store';
import { useUi } from './ui-store';
import { useWorkspace } from './workspace-store';

let api: FakeApi;
const tabs = () => useTabs.getState();
const ids = () => tabs().tabs.map((t) => `${t.requestId}${t.preview ? '?' : ''}`);
const toasts = () => useUi.getState().toasts.map((t) => `${t.kind}: ${t.message}`);

beforeEach(() => {
  api = installFakeApi();
  vi.useFakeTimers();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        items: [
          makeRequest({ id: 'a' }),
          makeRequest({ id: 'b' }),
          makeFolder([makeRequest({ id: 'c' })]),
        ],
      }),
      makeProject({ id: 'p2', items: [makeRequest({ id: 'd' })] }),
    ],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('opening tabs', () => {
  it('a single click opens a preview tab that the next single click replaces', () => {
    tabs().open('p1', 'a', false);
    tabs().open('p1', 'b', false);
    expect(ids()).toEqual(['b?']);
    expect(tabs().activeId).toBe('b');
  });

  it('a pinned open adds a tab; re-opening a preview tab pinned pins it', () => {
    tabs().open('p1', 'a', true);
    tabs().open('p1', 'b', false);
    tabs().open('p1', 'b', true);
    expect(ids()).toEqual(['a', 'b']);
    tabs().open('p1', 'a', false);
    expect(ids()).toEqual(['a', 'b']);
    expect(tabs().activeId).toBe('a');
  });

  it('pin turns the preview tab into a normal one', () => {
    tabs().open('p1', 'a', false);
    tabs().pin('a');
    tabs().pin('missing');
    expect(ids()).toEqual(['a']);
  });

  it('persists open tabs to settings after a short delay', async () => {
    tabs().open('p1', 'a', true);
    tabs().open('p1', 'b', true);
    expect(api.settings.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.settings.update).toHaveBeenCalledExactlyOnceWith({
      openTabs: [
        { requestId: 'a', projectId: 'p1' },
        { requestId: 'b', projectId: 'p1' },
      ],
      activeTabRequestId: 'b',
    });
  });
});

describe('closing, activating and cycling', () => {
  beforeEach(() => {
    for (const id of ['a', 'b', 'c']) tabs().open('p1', id, true);
  });

  it('closing the active tab activates its right neighbour, or the last tab', () => {
    tabs().activate('b');
    tabs().close('b');
    expect(tabs().activeId).toBe('c');
    tabs().close('c');
    expect(tabs().activeId).toBe('a');
    tabs().close('a');
    expect(tabs().activeId).toBeNull();
  });

  it('closing another tab keeps the active one; closing an unknown tab does nothing', () => {
    tabs().close('a');
    expect(tabs().activeId).toBe('c');
    tabs().close('zzz');
    expect(ids()).toEqual(['b', 'c']);
  });

  it('closing drops the response and cancels an in-flight send', async () => {
    useTabs.setState({ responses: { c: okResponse() }, sending: { c: 'send-1' } });
    tabs().close('c');
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs().responses).toEqual({});
    expect(api.http.cancel).toHaveBeenCalledWith('send-1');
  });

  it('cycles forwards and backwards with wrap-around', () => {
    tabs().cycle(1);
    expect(tabs().activeId).toBe('a');
    tabs().cycle(-1);
    expect(tabs().activeId).toBe('c');
  });

  it('cycling with no tabs does nothing', () => {
    useTabs.setState({ tabs: [], activeId: null });
    tabs().cycle(1);
    expect(tabs().activeId).toBeNull();
  });
});

describe('restore and sync', () => {
  it('restores saved tabs, dropping ones whose request is gone', () => {
    tabs().restore(
      [
        { requestId: 'a', projectId: 'p1' },
        { requestId: 'gone', projectId: 'p1' },
      ],
      'gone',
    );
    expect(ids()).toEqual(['a']);
    expect(tabs().activeId).toBe('a');
  });

  it('keeps the saved active tab', () => {
    tabs().restore(
      [
        { requestId: 'a', projectId: 'p1' },
        { requestId: 'd', projectId: 'p2' },
      ],
      'd',
    );
    expect(tabs().activeId).toBe('d');
  });

  it('follows a request moved to another project', () => {
    tabs().open('p1', 'a', true);
    useWorkspace.getState().move('p1', 'a', 'p2', null);
    expect(tabs().tabs.find((t) => t.requestId === 'a')?.projectId).toBe('p2');
  });

  it('updates the project of a tab whose request now lives in another project', () => {
    tabs().open('p1', 'a', true);
    const [p1, p2] = useWorkspace.getState().projects;
    if (!p1 || !p2) throw new Error('fixture');
    const moved = p1.items[0];
    if (!moved) throw new Error('fixture');
    useWorkspace.setState({
      projects: [
        { ...p1, items: p1.items.slice(1) },
        { ...p2, items: [...p2.items, moved] },
      ],
    });
    expect(tabs().tabs.find((t) => t.requestId === 'a')?.projectId).toBe('p2');
  });

  it('closes tabs of deleted requests', () => {
    tabs().open('p1', 'a', true);
    tabs().open('p1', 'b', true);
    void useWorkspace.getState().remove('p1', 'b');
    expect(ids()).toEqual(['a']);
    expect(tabs().activeId).toBe('a');
  });

  it('sync with no changes keeps the same tab list', () => {
    tabs().open('p1', 'a', true);
    const before = tabs().tabs;
    tabs().sync(useWorkspace.getState().projects);
    expect(tabs().tabs).toBe(before);
  });
});

describe('send and cancel', () => {
  beforeEach(() => {
    tabs().open('p1', 'a', true);
  });

  it('flushes pending edits, sends, and stores the response', async () => {
    useWorkspace.getState().updateRequest('p1', 'a', (r) => ({ ...r, url: 'http://edited' }));
    await tabs().send('a');
    expect(api.workspace.save).toHaveBeenCalledBefore(api.http.send);
    expect(api.http.send.mock.lastCall?.[0]).toMatchObject({
      projectId: 'p1',
      request: { url: 'http://edited' },
    });
    expect(tabs().responses.a).toEqual(okResponse());
    expect(tabs().sending).toEqual({});
  });

  it('warns about unresolved variables', async () => {
    api.http.send.mockResolvedValue(okResponse({ unresolved: ['host', 'id'] }));
    await tabs().send('a');
    expect(toasts()).toEqual(['warning: Unresolved variables: {{host}}, {{id}}']);
  });

  it('names an invalid tag without its encoded arguments', async () => {
    api.http.send.mockResolvedValue(okResponse({ unresolved: ['$response path:%zz'] }));
    await tabs().send('a');
    expect(toasts()).toEqual(['warning: Unresolved variables: {{$response … (not a valid tag)}}']);
  });

  it('shows an error toast when the bridge rejects', async () => {
    api.http.send.mockRejectedValue(new Error('boom'));
    await tabs().send('a');
    expect(toasts()).toEqual(['error: Send failed: boom']);
    expect(tabs().sending).toEqual({});
  });

  it('ignores a second send while one is in flight, and unknown or missing requests', async () => {
    let finish: () => void = () => undefined;
    api.http.send.mockImplementation(
      () =>
        new Promise(
          (resolve) =>
            (finish = () => {
              resolve(okResponse());
            }),
        ),
    );
    const first = tabs().send('a');
    await vi.advanceTimersByTimeAsync(0);
    await tabs().send('a');
    await tabs().send('not-open');
    useWorkspace.setState({ projects: [] });
    finish();
    await first;
    expect(api.http.send).toHaveBeenCalledTimes(1);
  });

  it('does not send when the request no longer exists', async () => {
    useTabs.setState({ tabs: [{ requestId: 'x', projectId: 'p1', preview: false }] });
    await tabs().send('x');
    expect(api.http.send).not.toHaveBeenCalled();
  });

  it('a cancel while pending edits are saved never starts the request', async () => {
    const previous = okResponse({ status: 201 });
    useTabs.setState({ responses: { a: previous } });
    let finishSave: () => void = () => undefined;
    api.workspace.save.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          finishSave = () => {
            resolve(undefined);
          };
        }),
    );
    useWorkspace.getState().updateRequest('p1', 'a', (r) => ({ ...r, url: 'http://edited' }));

    const sending = tabs().send('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.workspace.save).toHaveBeenCalled(); // Still flushing.
    await tabs().cancel('a');
    finishSave();
    await sending;

    expect(api.http.send).not.toHaveBeenCalled();
    expect(tabs().responses.a).toMatchObject({ status: 0, error: 'Request cancelled' });
    expect(tabs().sending).toEqual({});
  });

  it('a cancel while the request is in flight discards its late response and warnings', async () => {
    let finishSend: (response: ResponseResult) => void = () => undefined;
    api.http.send.mockImplementation(
      () =>
        new Promise<ResponseResult>((resolve) => {
          finishSend = resolve;
        }),
    );

    const sending = tabs().send('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(api.http.send).toHaveBeenCalledTimes(1); // In flight.
    await tabs().cancel('a');
    finishSend(okResponse({ status: 200, unresolved: ['host'] }));
    await sending;

    expect(tabs().responses.a).toMatchObject({ status: 0, error: 'Request cancelled' });
    expect(toasts()).toEqual([]);
    expect(tabs().sending).toEqual({});
  });

  it('cancel asks main to abort the in-flight send', async () => {
    useTabs.setState({ sending: { a: 'sid' } });
    await tabs().cancel('a');
    await tabs().cancel('b');
    expect(api.http.cancel).toHaveBeenCalledExactlyOnceWith('sid');
  });
});

describe('OAuth tokens, history view and Copy as cURL', () => {
  const auth = {
    type: 'oauth2',
    grantType: 'client_credentials',
    accessTokenUrl: 'u',
    authUrl: '',
    clientId: 'c',
    clientSecret: '',
    scope: '',
    redirectUri: '',
    clientAuth: 'header',
    accessToken: 'old',
    refreshToken: 'rt',
    expiresAt: 1,
    headerPrefix: 'Bearer',
  } as const;
  const requestA = () =>
    useWorkspace.getState().projects[0]?.items.find((i) => i.id === 'a') as RequestDefinition;

  beforeEach(() => {
    tabs().open('p1', 'a', true);
  });

  it('stores refreshed tokens on an OAuth 2.0 request only', async () => {
    const tokens = { accessToken: 'new', refreshToken: 'rt2', expiresAt: 99 };
    api.http.send.mockResolvedValue(okResponse({ tokens }));
    await tabs().send('a');
    expect(requestA().auth).toEqual({ type: 'none' });
    useWorkspace.getState().updateRequest('p1', 'a', (r) => ({ ...r, auth }));
    await tabs().send('a');
    expect(requestA().auth).toEqual({ ...auth, ...tokens });
  });

  it('views a history entry until the next send', async () => {
    const entry = {
      id: 'h1',
      timestamp: '2026-01-01T00:00:00.000Z',
      method: 'GET',
      url: '{{base}}/x',
      ...okResponse(),
    };
    tabs().viewHistory('a', entry);
    expect(tabs().viewing.a).toBe(entry);
    tabs().viewHistory('a', null);
    expect(tabs().viewing).toEqual({});
    tabs().viewHistory('a', entry);
    await tabs().send('a');
    expect(tabs().viewing).toEqual({});
  });

  it('copies the request as curl to the clipboard, and can send afterwards', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await copyAsCurl('p1', 'a');
    expect(api.http.curl.mock.lastCall?.[0]).toMatchObject({
      projectId: 'p1',
      request: { id: 'a' },
    });
    expect(writeText).toHaveBeenCalledWith("curl 'http://x'");
    expect(toasts()).toEqual(['success: Copied as cURL']);
    expect(api.http.send).not.toHaveBeenCalled();
  });

  it('sends and copies the request as sent', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    api.http.send.mockResolvedValueOnce({ ...okResponse(), curl: "curl 'http://sent'" });
    await copyAsCurl('p1', 'a', true);
    expect(api.http.send.mock.lastCall?.[0]).toMatchObject({ withCurl: true });
    expect(api.http.curl).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("curl 'http://sent'");
    expect(toasts()).toEqual(['success: Copied as cURL']);

    api.http.send.mockResolvedValueOnce({ ...okResponse(), status: 0, error: 'Variable {{t}}: x' });
    await copyAsCurl('p1', 'a', true);
    expect(toasts()).toContain('error: Could not copy as cURL: Variable {{t}}: x');
  });

  it('keeps the response and tokens when the clipboard refuses, and reports why curl failed', async () => {
    const oauth = {
      type: 'oauth2',
      grantType: 'client_credentials',
      accessTokenUrl: '',
      authUrl: '',
      clientId: '',
      clientSecret: '',
      scope: '',
      redirectUri: '',
      clientAuth: 'body',
      accessToken: 'old',
      refreshToken: 'r1',
      expiresAt: 1,
      headerPrefix: 'Bearer',
    } as const;
    useWorkspace.getState().updateRequest('p2', 'd', (r) => ({ ...r, auth: oauth }));
    const writeText = vi.fn().mockRejectedValue(new Error('Document is not focused.'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const tokens = { accessToken: 'new', refreshToken: 'r2', expiresAt: 5 };
    const response = {
      ...okResponse(),
      curl: 'curl x',
      sourceTokens: [{ projectId: 'p2', requestId: 'd', tokens }],
    };
    api.http.send.mockResolvedValueOnce(response);
    await copyAsCurl('p1', 'a', true);
    expect(tabs().responses.a).toEqual(response);
    const project = useWorkspace.getState().projects.find((p) => p.id === 'p2');
    expect(project && findRequest(project.items, 'd')?.auth).toMatchObject(tokens);
    expect(toasts()).toEqual(['error: Could not copy as cURL: Document is not focused.']);

    api.http.send.mockResolvedValueOnce({ ...okResponse(), curlError: 'bad field name' });
    await copyAsCurl('p1', 'a', true);
    expect(toasts()).toContain('error: Could not copy as cURL: bad field name');
  });

  it('does not copy for a send that was cancelled', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    let resolve!: (r: ResponseResult) => void;
    api.http.send.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const sending = copyAsCurl('p1', 'a', true);
    await vi.waitFor(() => {
      expect(api.http.send).toHaveBeenCalled();
    });
    await tabs().cancel('a');
    resolve({ ...okResponse(), curl: 'curl x' });
    await sending;
    expect(writeText).not.toHaveBeenCalled();
  });

  it('reports a failed copy and ignores unknown requests', async () => {
    api.http.curl.mockRejectedValue(new Error('Invalid URL: x'));
    await copyAsCurl('p1', 'a');
    expect(toasts()).toEqual(['error: Could not copy as cURL: Invalid URL: x']);
    await copyAsCurl('p1', 'missing');
    expect(api.http.curl).toHaveBeenCalledOnce();
  });
});
