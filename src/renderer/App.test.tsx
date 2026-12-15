import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../test/support/renderer';
import { DEFAULT_SETTINGS } from '../shared/models';
import { App } from './App';
import { flushPendingWrites, useTabs } from './stores/tabs-store';
import { useUi } from './stores/ui-store';
import { useWorkspace } from './stores/workspace-store';

let api: FakeApi;

/** jsdom has no matchMedia; `stacked` says whether the narrow-window query matches. */
function stubMatchMedia(stacked: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: stacked && query === '(max-width: 1099px)',
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** Renders the app and waits until the workspace has loaded. */
async function renderApp(): Promise<void> {
  render(<App />);
  expect(screen.getByText('Loading…')).toBeTruthy();
  await screen.findByTestId('explorer');
}

/** A debounced save is now pending. */
function editRequest(): void {
  act(() => {
    useWorkspace.getState().updateRequest('p1', 'r1', (r) => ({ ...r, name: 'Edited' }));
  });
}

beforeEach(() => {
  api = installFakeApi();
  api.workspace.list.mockResolvedValue([
    makeProject({ id: 'p1', items: [makeRequest({ id: 'r1', name: 'Users' })] }),
    makeProject({ id: 'p2' }),
  ]);
  api.settings.get.mockResolvedValue({
    ...DEFAULT_SETTINGS,
    openTabs: [{ projectId: 'p1', requestId: 'r1' }],
    activeTabRequestId: 'r1',
  });
  resetStores();
  useWorkspace.setState({ loaded: false });
  stubMatchMedia(false);
  // jsdom has no pointer capture (used by the splitters).
  HTMLElement.prototype.setPointerCapture = vi.fn();
});

afterEach(async () => {
  // The stores' debounce timers are module-level: drain them so tests do not leak writes.
  await flushPendingWrites();
});

describe('App', () => {
  it('restores the saved tabs and expands the first project on load', async () => {
    await renderApp();
    expect(screen.getByTestId('tab-r1').getAttribute('aria-selected')).toBe('true');
    expect(useTabs.getState().activeId).toBe('r1');
    expect(useUi.getState().expanded).toEqual({ p1: true });
  });

  it('restores the saved expanded rows and saves changes to them', async () => {
    api.settings.get.mockResolvedValue({ ...DEFAULT_SETTINGS, expandedIds: ['p2'] });
    await renderApp();
    expect(useUi.getState().expanded).toEqual({ p2: true });
    act(() => {
      useUi.getState().setExpanded('p1', true);
      useUi.getState().setExpanded('p2', false);
    });
    expect(api.settings.update).toHaveBeenLastCalledWith({ expandedIds: ['p1'] });
    act(() => {
      useUi.getState().select(null); // Other UI changes do not save.
    });
    expect(api.settings.update).toHaveBeenCalledTimes(2);
  });

  it('offers a restart when an update is downloaded, saving pending edits first', async () => {
    await renderApp();
    editRequest();
    act(() => {
      api.events.onUpdateState.mock.lastCall?.[0]({
        state: 'downloaded',
        version: '2.0.0',
      });
    });
    expect(screen.getByTestId('toast-info').textContent).toContain('Update 2.0.0 is ready.');

    fireEvent.click(screen.getByTestId('toast-action'));
    await waitFor(() => {
      expect(api.updates.install).toHaveBeenCalled();
    });
    expect(api.workspace.save).toHaveBeenCalledBefore(api.updates.install);
  });

  it('persists the layout when a splitter is released', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1000, 800),
    );
    await renderApp();
    const explorer = screen.getByTestId('splitter-explorer');
    fireEvent.pointerDown(explorer, { clientX: 0 });
    fireEvent.pointerMove(explorer, { clientX: 40 });
    fireEvent.pointerUp(explorer);
    expect(api.settings.update).toHaveBeenLastCalledWith({
      sidebarWidth: DEFAULT_SETTINGS.sidebarWidth + 40,
      requestPaneRatio: DEFAULT_SETTINGS.requestPaneRatio,
    });

    const panes = screen.getByTestId('splitter-panes');
    fireEvent.pointerDown(panes, { clientX: 0 });
    fireEvent.pointerMove(panes, { clientX: 100 }); // 100 of 1000 px wide.
    fireEvent.pointerUp(panes);
    expect(api.settings.update.mock.lastCall?.[0].requestPaneRatio).toBeCloseTo(0.6);
  });

  it('stacks the panes in a narrow window and resizes them vertically', async () => {
    stubMatchMedia(true);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 1000, 800),
    );
    await renderApp();
    expect(document.querySelector('.workspace')?.className).toBe('workspace stacked');

    const panes = screen.getByTestId('splitter-panes');
    expect(panes.getAttribute('aria-orientation')).toBe('horizontal');
    fireEvent.pointerDown(panes, { clientY: 0 });
    fireEvent.pointerMove(panes, { clientY: 80 }); // 80 of 800 px tall.
    fireEvent.pointerUp(panes);
    expect(api.settings.update.mock.lastCall?.[0].requestPaneRatio).toBeCloseTo(0.6);
  });

  it('holds the window close until pending writes are saved, then closes', async () => {
    const close = vi.spyOn(window, 'close').mockImplementation(() => undefined);
    await renderApp();
    editRequest();

    const held = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(held);
    expect(held.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(close).toHaveBeenCalledTimes(1);
    });
    expect(api.workspace.save).toHaveBeenCalledBefore(close);

    const free = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
