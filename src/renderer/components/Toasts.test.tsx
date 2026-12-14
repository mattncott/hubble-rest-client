import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStores } from '../../../test/support/renderer';
import { useUi } from '../stores/ui-store';
import { Toasts } from './Toasts';

beforeEach(() => {
  resetStores();
});

describe('Toasts', () => {
  it('shows toasts, runs actions and dismisses', () => {
    const run = vi.fn();
    render(<Toasts />);
    act(() => {
      useUi.getState().toast('info', 'Update ready', { label: 'Restart', run });
      useUi.getState().toast('error', 'Oops');
    });
    expect(screen.getByTestId('toast-info').textContent).toContain('Update ready');

    fireEvent.click(screen.getByTestId('toast-action'));
    expect(run).toHaveBeenCalled();
    expect(screen.queryByTestId('toast-info')).toBeNull();

    fireEvent.click(screen.getByTestId('toast-dismiss'));
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });
});
