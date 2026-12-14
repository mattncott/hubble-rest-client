import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { installFakeApi, resetStores, type FakeApi } from '../../../test/support/renderer';
import type { UpdateState } from '../../shared/models';
import { useUi } from '../stores/ui-store';
import { StatusBar } from './StatusBar';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores();
});

describe('StatusBar', () => {
  it.each<[UpdateState, string]>([
    [{ state: 'dev' }, 'Updates off (development build)'],
    [{ state: 'disabled' }, 'Automatic updates off'],
    [{ state: 'idle' }, 'Up to date'],
    [{ state: 'checking' }, 'Checking for updates…'],
    [{ state: 'available', version: '2.0.0' }, 'Downloading update 2.0.0…'],
    [{ state: 'error', message: '404' }, 'Update check failed'],
  ])('describes %o', (update, text) => {
    render(<StatusBar version="1.2.3" update={update} />);
    expect(screen.getByTestId('app-version').textContent).toBe('v1.2.3');
    expect(screen.getByTestId('update-state').textContent).toBe(text);
  });

  it('shows the error message on hover', () => {
    render(<StatusBar version="1" update={{ state: 'error', message: 'HttpError: 404' }} />);
    expect(screen.getByTestId('update-state').title).toBe('HttpError: 404');
  });

  it('offers restart when an update is downloaded', async () => {
    render(<StatusBar version="1" update={{ state: 'downloaded', version: '2.0.0' }} />);
    fireEvent.click(screen.getByTestId('update-restart'));
    // Install waits for pending saves to flush first.
    await waitFor(() => {
      expect(api.updates.install).toHaveBeenCalled();
    });
  });

  it('opens settings', () => {
    render(<StatusBar version="1" update={{ state: 'idle' }} />);
    fireEvent.click(screen.getByTestId('status-settings'));
    expect(useUi.getState().modal).toEqual({ kind: 'settings' });
  });
});
