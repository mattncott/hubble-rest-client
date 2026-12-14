import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest } from '../../../test/support/builders';
import { installFakeApi, resetStores } from '../../../test/support/renderer';
import { useTabs } from '../stores/tabs-store';
import { useWorkspace } from '../stores/workspace-store';
import { TabStrip } from './TabStrip';

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p',
        items: [
          makeRequest({ id: 'a', name: 'Alpha', method: 'DELETE' }),
          makeRequest({ id: 'b', name: 'Beta' }),
        ],
      }),
    ],
  });
  useTabs.getState().open('p', 'a', true);
  useTabs.getState().open('p', 'b', false);
});

describe('TabStrip', () => {
  it('shows each tab with its method, the active and preview states and a dirty marker', () => {
    act(() => {
      useWorkspace.setState({ dirty: { a: true } });
    });
    render(<TabStrip onNew={vi.fn()} />);
    const alpha = screen.getByTestId('tab-a');
    const beta = screen.getByTestId('tab-b');
    expect(alpha.textContent).toContain('DEL');
    expect(alpha.querySelector('[data-testid="tab-dirty"]')).not.toBeNull();
    expect(beta.className).toContain('active');
    expect(beta.className).toContain('preview');
    expect(beta.getAttribute('aria-selected')).toBe('true');
  });

  it('activates on click, pins on double click and closes with the button or middle click', () => {
    render(<TabStrip onNew={vi.fn()} />);
    fireEvent.click(screen.getByTestId('tab-a'));
    expect(useTabs.getState().activeId).toBe('a');

    fireEvent.doubleClick(screen.getByTestId('tab-b'));
    expect(screen.getByTestId('tab-b').className).not.toContain('preview');

    fireEvent.click(screen.getByTestId('tab-close-a'));
    expect(screen.queryByTestId('tab-a')).toBeNull();

    fireEvent(
      screen.getByTestId('tab-b'),
      new MouseEvent('auxclick', { bubbles: true, button: 2 }),
    );
    expect(screen.queryByTestId('tab-b')).not.toBeNull();
    fireEvent(
      screen.getByTestId('tab-b'),
      new MouseEvent('auxclick', { bubbles: true, button: 1 }),
    );
    expect(screen.queryByTestId('tab-b')).toBeNull();
  });

  it('skips tabs whose request cannot be found and calls onNew from the + button', () => {
    useTabs.setState({
      tabs: [...useTabs.getState().tabs, { requestId: 'ghost', projectId: 'p', preview: false }],
    });
    const onNew = vi.fn();
    render(<TabStrip onNew={onNew} />);
    expect(screen.queryByTestId('tab-ghost')).toBeNull();
    fireEvent.click(screen.getByTestId('tab-new'));
    expect(onNew).toHaveBeenCalled();
  });

  it('scrolls sideways when the mouse wheel moves vertically over the strip', () => {
    render(<TabStrip onNew={vi.fn()} />);
    const strip = screen.getByTestId('tab-strip');
    fireEvent.wheel(strip, { deltaY: 120 });
    expect(strip.scrollLeft).toBe(120);
    fireEvent.wheel(strip, { deltaX: 50, deltaY: 10 }); // Mostly sideways: left to the browser.
    expect(strip.scrollLeft).toBe(120);
  });

  it('scrolls the active tab into view when it changes', () => {
    // jsdom has no scrollIntoView; the component calls it only when it exists.
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      render(<TabStrip onNew={vi.fn()} />);
      scrollIntoView.mockClear();
      fireEvent.click(screen.getByTestId('tab-a'));
      expect(scrollIntoView).toHaveBeenCalledWith({ inline: 'nearest', block: 'nearest' });
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByTestId('tab-a'));
    } finally {
      // @ts-expect-error -- remove the stub so jsdom is back to its real (missing) API.
      delete Element.prototype.scrollIntoView;
    }
  });
});
