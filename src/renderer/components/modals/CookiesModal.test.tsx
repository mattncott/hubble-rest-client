import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import type { CookieInfo } from '../../../shared/models';
import { useUi } from '../../stores/ui-store';
import { CookiesModal } from './CookiesModal';

let api: FakeApi;
const cookie = (domain: string, name: string, extra: Partial<CookieInfo> = {}): CookieInfo => ({
  domain,
  path: '/',
  name,
  expires: null,
  secure: false,
  httpOnly: false,
  ...extra,
});

beforeEach(() => {
  api = installFakeApi();
  resetStores();
});

describe('CookiesModal', () => {
  it('lists cookies grouped by domain', async () => {
    api.cookies.list.mockResolvedValue([
      cookie('b.test', 'sid', { secure: true, httpOnly: true, expires: '2030-01-01T00:00:00Z' }),
      cookie('a.test', 'x'),
    ]);
    render(<CookiesModal />);
    const b = await screen.findByTestId('cookies-domain-b.test');
    expect(b.textContent).toContain('Secure, HttpOnly');
    expect(screen.getByTestId('cookies-domain-a.test').textContent).toContain('Session');
    const domains = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(domains).toEqual(['a.test', 'b.test']);
  });

  it('deletes one cookie and clears all, then reloads the list', async () => {
    api.cookies.list.mockResolvedValueOnce([cookie('a.test', 'x'), cookie('a.test', 'y')]);
    api.cookies.list.mockResolvedValueOnce([cookie('a.test', 'y')]);
    api.cookies.list.mockResolvedValue([]);
    render(<CookiesModal />);
    fireEvent.click(await screen.findByTestId('cookie-delete-a.test-x'));
    await waitFor(() => {
      expect(screen.queryByTestId('cookie-delete-a.test-x')).toBeNull();
    });
    expect(api.cookies.delete).toHaveBeenCalledWith(cookie('a.test', 'x'));
    fireEvent.click(screen.getByTestId('cookies-clear'));
    expect(await screen.findByTestId('cookies-empty')).toBeTruthy();
    expect(api.cookies.clear).toHaveBeenCalled();
    expect(screen.getByTestId('cookies-clear')).toHaveProperty('disabled', true);
  });

  it('reports errors', async () => {
    api.cookies.list.mockRejectedValueOnce(new Error('nope'));
    render(<CookiesModal />);
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)?.message).toBe('Cookies: nope');
    });
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('reports a failed delete', async () => {
    api.cookies.list.mockResolvedValue([cookie('a.test', 'x')]);
    api.cookies.delete.mockRejectedValueOnce(new Error('locked'));
    render(<CookiesModal />);
    fireEvent.click(await screen.findByTestId('cookie-delete-a.test-x'));
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)?.message).toBe('Cookies: locked');
    });
  });
});
