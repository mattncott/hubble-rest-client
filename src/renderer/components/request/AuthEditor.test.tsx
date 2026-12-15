import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import type { OAuth2Auth, OAuthTokens, RequestDefinition } from '../../../shared/models';
import { useUi } from '../../stores/ui-store';
import { AuthEditor } from './AuthEditor';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores();
});

const oauth2 = (patch: Partial<OAuth2Auth> = {}): OAuth2Auth => ({
  type: 'oauth2',
  grantType: 'authorization_code',
  accessTokenUrl: 'https://id/token',
  authUrl: 'https://id/auth',
  clientId: 'c',
  clientSecret: 's',
  scope: '',
  redirectUri: 'http://127.0.0.1:53682/callback',
  clientAuth: 'header',
  accessToken: '',
  refreshToken: '',
  expiresAt: null,
  headerPrefix: 'Bearer',
  ...patch,
});

type Updater = (r: RequestDefinition) => RequestDefinition;

function setup(request: RequestDefinition) {
  const onChange = vi.fn<(fn: Updater) => void>();
  render(<AuthEditor projectId="p" request={request} onChange={onChange} />);
  /** Applies the last update to `target` (defaults to the rendered request). */
  return (target: RequestDefinition = request) => onChange.mock.lastCall?.[0](target);
}

describe('AuthEditor', () => {
  it('switches between none and bearer', () => {
    const none = makeRequest();
    const apply = setup(none);
    expect(screen.getByText('This request does not use authentication.')).toBeTruthy();
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'bearer' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: '', prefix: 'Bearer' });
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'none' } });
    expect(apply()?.auth).toEqual({ type: 'none' });
  });

  it('edits the token and prefix', () => {
    const bearer = makeRequest({ auth: { type: 'bearer', token: 'abc' } });
    const apply = setup(bearer);
    expect(screen.getByTestId('auth-prefix')).toHaveProperty('value', 'Bearer');
    fireEvent.change(screen.getByTestId('auth-token'), { target: { value: '{{token}}' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    fireEvent.change(screen.getByTestId('auth-prefix'), { target: { value: 'Token' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: 'abc', prefix: 'Token' });
  });

  it('leaves the request alone if auth changed to none before the edit applies', () => {
    const apply = setup(makeRequest({ auth: { type: 'bearer', token: 'abc' } }));
    const none = makeRequest();
    fireEvent.change(screen.getByTestId('auth-token'), { target: { value: 'x' } });
    expect(apply(none)).toBe(none);
    fireEvent.change(screen.getByTestId('auth-prefix'), { target: { value: 'y' } });
    expect(apply(none)).toBe(none);
  });

  it('hides the token until shown', () => {
    setup(makeRequest({ auth: { type: 'bearer', token: 'abc' } }));
    expect(screen.getByTestId('auth-token')).toHaveProperty('type', 'password');
    fireEvent.click(screen.getByTestId('auth-token-toggle'));
    expect(screen.getByTestId('auth-token')).toHaveProperty('type', 'text');
    expect(screen.getByTestId('auth-token-toggle').textContent).toBe('Hide');
  });

  it('offers defaults for basic, API key and OAuth 2.0', () => {
    const apply = setup(makeRequest());
    const pick = (value: string) => {
      fireEvent.change(screen.getByTestId('auth-type'), { target: { value } });
      return apply()?.auth;
    };
    expect(pick('basic')).toEqual({ type: 'basic', username: '', password: '' });
    expect(pick('apikey')).toEqual({ type: 'apikey', key: '', value: '', addTo: 'header' });
    expect(pick('oauth2')).toEqual(
      oauth2({ authUrl: '', accessTokenUrl: '', clientId: '', clientSecret: '' }),
    );
  });

  it('edits basic and API key fields, masking the secrets', () => {
    const apply = setup(makeRequest({ auth: { type: 'basic', username: 'u', password: 'p' } }));
    expect(screen.getByTestId('auth-password')).toHaveProperty('type', 'password');
    fireEvent.change(screen.getByTestId('auth-username'), { target: { value: 'me' } });
    expect(apply()?.auth).toEqual({ type: 'basic', username: 'me', password: 'p' });
  });

  it('edits API key placement', () => {
    const apply = setup(
      makeRequest({ auth: { type: 'apikey', key: 'k', value: 'v', addTo: 'header' } }),
    );
    expect(screen.getByTestId('auth-value')).toHaveProperty('type', 'password');
    fireEvent.change(screen.getByTestId('auth-addTo'), { target: { value: 'query' } });
    expect(apply()?.auth).toMatchObject({ addTo: 'query' });
  });

  it('shows auth-code-only fields for that grant and edits the OAuth settings', () => {
    const apply = setup(makeRequest({ auth: oauth2() }));
    expect(screen.getByTestId('auth-authUrl')).toBeTruthy();
    expect(screen.getByTestId('auth-token-status').textContent).toBe('No token yet');
    fireEvent.change(screen.getByTestId('auth-grantType'), {
      target: { value: 'client_credentials' },
    });
    expect(apply()?.auth).toMatchObject({ grantType: 'client_credentials' });
    fireEvent.change(screen.getByTestId('auth-clientAuth'), { target: { value: 'body' } });
    expect(apply()?.auth).toMatchObject({ clientAuth: 'body' });
    fireEvent.change(screen.getByTestId('auth-scope'), { target: { value: 'read' } });
    expect(apply()?.auth).toMatchObject({ scope: 'read' });
  });

  it.each([
    [{ accessToken: 'a' }, 'Token has no known expiry'],
    [{ accessToken: 'a', expiresAt: 1 }, 'Expired'],
    [{ accessToken: 'a', expiresAt: 1, refreshToken: 'r' }, 'refreshed on send'],
    [{ accessToken: 'a', expiresAt: Date.now() + 3_600_000 }, 'Expires'],
  ])('describes the token state %#', (patch, text) => {
    setup(makeRequest({ auth: oauth2(patch) }));
    expect(screen.getByTestId('auth-token-status').textContent).toContain(text);
  });

  it('gets a new token and stores it on the request', async () => {
    const request = makeRequest({ auth: oauth2({ grantType: 'client_credentials' }) });
    resetStores({ projects: [makeProject({ id: 'p', items: [request] })] });
    const apply = setup(request);
    fireEvent.click(screen.getByTestId('auth-get-token'));
    expect(screen.getByTestId('auth-token-status').textContent).toBe('Requesting a token…');
    await waitFor(() => {
      expect(apply()?.auth).toMatchObject({ accessToken: 'at', refreshToken: '' });
    });
    expect(api.oauth.getToken).toHaveBeenCalledWith({ projectId: 'p', request });
    expect(useUi.getState().toasts.at(-1)?.kind).toBe('success');
  });

  it('can cancel a login, and reports failures', async () => {
    let fail: (err: Error) => void = () => undefined;
    api.oauth.getToken.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const request = makeRequest({ auth: oauth2() });
    setup(request);
    fireEvent.click(screen.getByTestId('auth-get-token'));
    expect(screen.getByTestId('auth-token-status').textContent).toBe(
      'Waiting for the browser login…',
    );
    fireEvent.click(await screen.findByTestId('auth-oauth-cancel'));
    expect(api.oauth.cancel).toHaveBeenCalledWith(request.id);
    fail(new Error('Login cancelled'));
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)?.message).toBe(
        'Could not get a token: Login cancelled',
      );
    });
    expect(screen.getByTestId('auth-get-token')).toBeTruthy();
  });

  it('keeps a login in progress across tab switches, per request', async () => {
    let finish: (tokens: OAuthTokens) => void = () => undefined;
    api.oauth.getToken.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const a = makeRequest({ auth: oauth2() });
    const b = makeRequest({ auth: oauth2() });
    const view = render(<AuthEditor projectId="p" request={a} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId('auth-get-token'));
    // Another request's editor is free and its Cancel would not touch a's flow.
    view.rerender(<AuthEditor projectId="p" request={b} onChange={vi.fn()} />);
    expect(screen.getByTestId('auth-get-token')).toBeTruthy();
    // Back on a (a fresh editor, as after a tab switch): still in progress.
    view.unmount();
    render(<AuthEditor projectId="p" request={a} onChange={vi.fn()} />);
    expect(screen.queryByTestId('auth-get-token')).toBeNull();
    fireEvent.click(screen.getByTestId('auth-oauth-cancel'));
    expect(api.oauth.cancel).toHaveBeenCalledWith(a.id);
    finish({ accessToken: 'at', refreshToken: '', expiresAt: null });
    expect(await screen.findByTestId('auth-get-token')).toBeTruthy();
    expect(api.oauth.getToken).toHaveBeenCalledOnce();
  });

  it('does not store a token that arrives after the auth type changed, and says so', async () => {
    const request = makeRequest({ auth: oauth2({ grantType: 'client_credentials' }) });
    resetStores({
      projects: [makeProject({ id: 'p', items: [{ ...request, auth: { type: 'none' } }] })],
    });
    const onChange = vi.fn<(fn: Updater) => void>();
    render(<AuthEditor projectId="p" request={request} onChange={onChange} />);
    fireEvent.click(screen.getByTestId('auth-get-token'));
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)).toMatchObject({
        kind: 'info',
        message: 'Got a token, but the request no longer uses OAuth 2.0: it was not saved',
      });
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('turns "Expires" into "Expired" when the token expires while shown', () => {
    vi.useFakeTimers();
    try {
      setup(makeRequest({ auth: oauth2({ accessToken: 'a', expiresAt: Date.now() + 1000 }) }));
      const status = () => screen.getByTestId('auth-token-status').textContent;
      expect(status()).toMatch(/^Expires/);
      act(() => {
        vi.advanceTimersByTime(1001);
      });
      expect(status()).toMatch(/^Expired/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the credentials of a type switched away from, within the session', () => {
    const request = makeRequest({ auth: { type: 'bearer', token: 'tok', prefix: 'Bearer' } });
    const onChange = vi.fn<(fn: Updater) => void>();
    const view = render(<AuthEditor projectId="p" request={request} onChange={onChange} />);
    const apply = (r: RequestDefinition) => onChange.mock.lastCall?.[0](r) ?? r;

    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'basic' } });
    const basic = apply(request);
    expect(basic.auth).toEqual({ type: 'basic', username: '', password: '' });
    view.rerender(<AuthEditor projectId="p" request={basic} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'bearer' } });
    expect(apply(basic).auth).toEqual({ type: 'bearer', token: 'tok', prefix: 'Bearer' });
  });

  it('forgets earlier credentials once the user switches to None', () => {
    const request = makeRequest({ auth: { type: 'bearer', token: 'tok', prefix: 'Bearer' } });
    const onChange = vi.fn<(fn: Updater) => void>();
    const view = render(<AuthEditor projectId="p" request={request} onChange={onChange} />);
    const apply = (r: RequestDefinition) => onChange.mock.lastCall?.[0](r) ?? r;

    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'basic' } });
    const basic = apply(request);
    view.rerender(<AuthEditor projectId="p" request={basic} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'none' } });
    const none = apply(basic);
    view.rerender(<AuthEditor projectId="p" request={none} onChange={onChange} />);
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'bearer' } });
    expect(apply(none).auth).toEqual({ type: 'bearer', token: '', prefix: 'Bearer' });
  });
});
