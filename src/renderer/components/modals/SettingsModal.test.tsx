import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { SettingsModal } from './SettingsModal';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores();
  useUi.getState().openModal({ kind: 'settings' });
});

const timeout = () => screen.getByTestId('setting-timeout');

describe('SettingsModal', () => {
  it('saves a valid timeout on Enter or blur', () => {
    render(<SettingsModal />);
    fireEvent.change(timeout(), { target: { value: '5000' } });
    fireEvent.keyDown(timeout(), { key: 'Enter' });
    expect(useWorkspace.getState().settings.requestTimeoutMs).toBe(5000);
    fireEvent.change(timeout(), { target: { value: '0' } });
    fireEvent.keyDown(timeout(), { key: 'a' });
    fireEvent.blur(timeout());
    expect(api.settings.update).toHaveBeenLastCalledWith({ requestTimeoutMs: 0 });
  });

  it.each(['-1', '1.5', '3600001'])('rejects %s and restores the saved value', (value) => {
    render(<SettingsModal />);
    fireEvent.change(timeout(), { target: { value } });
    fireEvent.blur(timeout());
    expect(timeout()).toHaveProperty('value', '30000');
    expect(api.settings.update).not.toHaveBeenCalled();
  });

  it('restores the saved value when the field is left empty', () => {
    render(<SettingsModal />);
    fireEvent.change(timeout(), { target: { value: '' } });
    fireEvent.blur(timeout());
    expect(api.settings.update).not.toHaveBeenCalled();
  });

  it('toggles automatic updates and changes the theme', () => {
    render(<SettingsModal />);
    fireEvent.click(screen.getByTestId('setting-autoupdate'));
    expect(api.settings.update).toHaveBeenCalledWith({ autoUpdate: false });
    fireEvent.change(screen.getByTestId('setting-theme'), { target: { value: 'hubble-dark' } });
    expect(api.settings.update).toHaveBeenCalledWith({ themeId: 'hubble-dark' });
  });

  it('checks for updates on demand and reports failures', async () => {
    render(<SettingsModal />);
    fireEvent.click(screen.getByTestId('check-updates'));
    expect(api.updates.check).toHaveBeenCalled();

    api.updates.check.mockRejectedValue(new Error('offline'));
    fireEvent.click(screen.getByTestId('check-updates'));
    await waitFor(() => {
      expect(useUi.getState().toasts.map((t) => t.message)).toEqual([
        'Update check failed: offline',
      ]);
    });
  });

  it('toggles history and cookies, clears history after confirming, and opens the cookies', async () => {
    render(<SettingsModal />);
    fireEvent.click(screen.getByTestId('setting-history'));
    expect(api.settings.update).toHaveBeenLastCalledWith({ saveHistory: false });
    fireEvent.click(screen.getByTestId('setting-cookies'));
    expect(api.settings.update).toHaveBeenLastCalledWith({ cookiesEnabled: false });

    fireEvent.click(screen.getByTestId('clear-history'));
    useUi.getState().resolveConfirm(false);
    await waitFor(() => {
      expect(useUi.getState().confirmState).toBeNull();
    });
    expect(api.history.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('clear-history'));
    await waitFor(() => {
      expect(useUi.getState().confirmState).not.toBeNull();
    });
    useUi.getState().resolveConfirm(true);
    await waitFor(() => {
      expect(api.history.delete).toHaveBeenCalledWith(null);
    });
    expect(useUi.getState().toasts.at(-1)?.message).toBe('Response history cleared');

    api.history.delete.mockRejectedValueOnce(new Error('busy'));
    fireEvent.click(screen.getByTestId('clear-history'));
    await waitFor(() => {
      expect(useUi.getState().confirmState).not.toBeNull();
    });
    useUi.getState().resolveConfirm(true);
    await waitFor(() => {
      expect(useUi.getState().toasts.at(-1)?.message).toBe('Could not clear history: busy');
    });

    fireEvent.click(screen.getByTestId('manage-cookies'));
    expect(useUi.getState().modal).toEqual({ kind: 'cookies' });
  });
});
