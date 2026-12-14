import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeEnvironment } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { EnvPicker } from './EnvPicker';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores({
    environments: [
      makeEnvironment({ id: 'dev', name: 'Dev', color: '#22aa22' }),
      makeEnvironment({ id: 'prod', name: 'Prod' }),
    ],
    settings: { activeEnvironmentId: 'dev' },
  });
});

describe('EnvPicker', () => {
  it('shows the active environment with its colour', () => {
    render(<EnvPicker />);
    const button = screen.getByTestId('env-picker');
    expect(button.textContent).toContain('Dev');
    expect(button.querySelector<HTMLElement>('.env-dot')?.style.background).toBe(
      'rgb(34, 170, 34)',
    );
  });

  it('shows "No environment" when none is active', () => {
    resetStores({ settings: { activeEnvironmentId: null } });
    render(<EnvPicker />);
    expect(screen.getByTestId('env-picker').textContent).toContain('No environment');
  });

  it('switches the active environment from the menu, marking the current one', () => {
    render(<EnvPicker />);
    fireEvent.click(screen.getByTestId('env-picker'));
    expect(screen.getByTestId('env-option-dev').textContent).toBe('✓ Dev');
    fireEvent.click(screen.getByTestId('env-option-prod'));
    expect(useWorkspace.getState().settings.activeEnvironmentId).toBe('prod');
    expect(api.settings.update).toHaveBeenCalledWith({ activeEnvironmentId: 'prod' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('can clear the environment or open the manager', () => {
    render(<EnvPicker />);
    fireEvent.click(screen.getByTestId('env-picker'));
    fireEvent.click(screen.getByTestId('env-option-none'));
    expect(useWorkspace.getState().settings.activeEnvironmentId).toBeNull();

    fireEvent.click(screen.getByTestId('env-picker'));
    fireEvent.click(screen.getByTestId('env-manage'));
    expect(useUi.getState().modal).toEqual({ kind: 'environments' });
  });

  it('toggles closed and closes on Escape', () => {
    render(<EnvPicker />);
    fireEvent.click(screen.getByTestId('env-picker'));
    fireEvent.click(screen.getByTestId('env-picker'));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByTestId('env-picker'));
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(useUi.getState().envPickerOpen).toBe(false);
  });
});
