import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetStores } from '../../../../test/support/renderer';
import { useUi } from '../../stores/ui-store';
import { ConfirmDialog } from './ConfirmDialog';

beforeEach(() => {
  resetStores();
});

describe('ConfirmDialog', () => {
  it('renders nothing without a pending confirm', () => {
    render(<ConfirmDialog />);
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
  });

  it.each([
    ['confirm-ok', true],
    ['confirm-cancel', false],
    ['confirm-dialog-close', false],
  ])('%s resolves %s', async (button, expected) => {
    render(<ConfirmDialog />);
    let answer: Promise<boolean> = Promise.resolve(!expected);
    act(() => {
      answer = useUi.getState().confirm('Delete "x"?', 'Remove');
    });
    expect(screen.getByText('Delete "x"?')).toBeTruthy();
    expect(screen.getByTestId('confirm-ok').textContent).toBe('Remove');
    fireEvent.click(screen.getByTestId(button));
    expect(await answer).toBe(expected);
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
  });
});
