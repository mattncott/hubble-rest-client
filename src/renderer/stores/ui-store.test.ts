import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetStores } from '../../../test/support/renderer';
import { TOAST_DURATION_MS } from '../../shared/constants';
import { useUi } from './ui-store';

beforeEach(() => {
  resetStores();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const ui = () => useUi.getState();

describe('ui store', () => {
  it('shows toasts and dismisses each after the toast duration', () => {
    const run = vi.fn();
    ui().toast('info', 'one');
    ui().toast('error', 'two', { label: 'Retry', run });
    expect(ui().toasts).toMatchObject([
      { kind: 'info', message: 'one' },
      { kind: 'error', message: 'two', action: { label: 'Retry' } },
    ]);
    expect('action' in (ui().toasts[0] ?? {})).toBe(false);

    vi.advanceTimersByTime(TOAST_DURATION_MS);
    expect(ui().toasts).toEqual([]);
  });

  it('dismisses a toast early', () => {
    ui().toast('success', 'done');
    const id = ui().toasts[0]?.id ?? -1;
    ui().dismissToast(id);
    expect(ui().toasts).toEqual([]);
  });

  it('opens and closes modals', () => {
    ui().openModal({ kind: 'export', projectId: 'p' });
    expect(ui().modal).toEqual({ kind: 'export', projectId: 'p' });
    ui().closeModal();
    expect(ui().modal).toBeNull();
  });

  it('confirm resolves with the answer and clears the dialog', async () => {
    const answer = ui().confirm('Delete it?');
    expect(ui().confirmState).toMatchObject({ message: 'Delete it?', confirmLabel: 'Delete' });
    ui().resolveConfirm(true);
    expect(await answer).toBe(true);
    expect(ui().confirmState).toBeNull();
  });

  it('a new confirm cancels the pending one', async () => {
    const first = ui().confirm('first', 'Remove');
    const second = ui().confirm('second');
    expect(await first).toBe(false);
    ui().resolveConfirm(false);
    expect(await second).toBe(false);
    ui().resolveConfirm(true); // No pending confirm: a no-op.
  });

  it('tracks selection, renaming, filter, env picker, expansion and URL focus requests', () => {
    ui().select({ projectId: 'p', itemId: null });
    ui().setRenaming('p');
    ui().setFilter('abc');
    ui().setEnvPickerOpen(true);
    ui().setExpanded('p', true);
    ui().setExpanded('f', false);
    ui().focusUrlBar();
    ui().focusUrlBar();
    expect(ui()).toMatchObject({
      selection: { projectId: 'p', itemId: null },
      renamingId: 'p',
      filter: 'abc',
      envPickerOpen: true,
      expanded: { p: true, f: false },
      urlFocusRequest: 2,
    });
  });
});
