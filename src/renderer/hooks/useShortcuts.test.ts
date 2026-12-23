import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../test/support/renderer';
import { findRequest } from '../../shared/tree';
import { useTabs } from '../stores/tabs-store';
import { useUi } from '../stores/ui-store';
import { useWorkspace } from '../stores/workspace-store';
import { useShortcuts } from './useShortcuts';

let api: FakeApi;
const ui = () => useUi.getState();
const tabs = () => useTabs.getState();

/** Dispatches a keydown on window and reports whether the hook claimed it. */
function press(key: string, mods: { ctrl?: boolean; shift?: boolean } = {}): boolean {
  const event = new KeyboardEvent('keydown', {
    key,
    ctrlKey: mods.ctrl ?? false,
    shiftKey: mods.shift ?? false,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        items: [
          makeRequest({ id: 'a', body: { type: 'json', text: '{"x":1}' } }),
          makeRequest({ id: 'b' }),
        ],
      }),
    ],
  });
  tabs().open('p1', 'a', true);
  tabs().open('p1', 'b', true);
  renderHook(() => {
    useShortcuts();
  });
});

describe('useShortcuts', () => {
  it('Ctrl+Enter sends the active request, but not while a modal is open', async () => {
    expect(press('Enter', { ctrl: true })).toBe(true);
    await vi.waitFor(() => {
      expect(api.http.send).toHaveBeenCalledTimes(1);
    });
    ui().openModal({ kind: 'settings' });
    expect(press('Enter', { ctrl: true })).toBe(false);
  });

  it('Ctrl+S saves, Ctrl+W closes the active tab and Ctrl+Tab cycles', () => {
    useWorkspace.getState().updateRequest('p1', 'b', (r) => ({ ...r, name: 'Edited' }));
    expect(press('s', { ctrl: true })).toBe(true);
    expect(api.workspace.save).toHaveBeenCalled();

    press('Tab', { ctrl: true });
    expect(tabs().activeId).toBe('a');
    press('Tab', { ctrl: true, shift: true });
    expect(tabs().activeId).toBe('b');

    press('w', { ctrl: true });
    expect(tabs().tabs.map((t) => t.requestId)).toEqual(['a']);
  });

  it('Ctrl+N creates a request; Ctrl+P, Ctrl+E and Ctrl+L open search, environments and the URL bar', async () => {
    press('n', { ctrl: true });
    await vi.waitFor(() => {
      expect(tabs().tabs).toHaveLength(3);
    });

    press('p', { ctrl: true });
    expect(ui().modal).toEqual({ kind: 'quick-search' });
    press('e', { ctrl: true });
    expect(ui()).toMatchObject({ modal: null, envPickerOpen: true });

    const before = ui().urlFocusRequest;
    press('l', { ctrl: true });
    expect(ui().urlFocusRequest).not.toBe(before);
  });

  it("Ctrl+P does not open search behind a field's own dialog", () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.append(dialog);
    expect(press('p', { ctrl: true })).toBe(false);
    expect(ui().modal).toBeNull();
    dialog.remove();
  });

  it('Ctrl+Shift+F beautifies the active JSON body', () => {
    tabs().activate('a');
    press('F', { ctrl: true, shift: true });
    const project = useWorkspace.getState().projects[0];
    expect(project && findRequest(project.items, 'a')?.body).toEqual({
      type: 'json',
      text: '{\n  "x": 1\n}',
    });
  });

  it('F2 renames the selection unless a rename is already in progress', () => {
    ui().select({ projectId: 'p1', itemId: 'b' });
    press('F2');
    expect(ui().renamingId).toBe('b');
    ui().select({ projectId: 'p1', itemId: 'a' });
    press('F2');
    expect(ui().renamingId).toBe('b');
  });

  it('leaves other keys alone', () => {
    expect(press('a')).toBe(false);
    expect(press('x', { ctrl: true })).toBe(false);
  });
});
