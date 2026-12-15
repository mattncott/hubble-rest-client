import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { findItem, findParentId } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Tree } from './Tree';

const ui = () => useUi.getState();
const row = (kind: string, id: string) => screen.getByTestId(`tree-${kind}-${id}`);
const items = (projectId: string) =>
  useWorkspace.getState().projects.find((p) => p.id === projectId)?.items ?? [];
const key = (el: HTMLElement, k: string, init: object = {}) => {
  fireEvent.keyDown(el, { key: k, ...init });
};

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        name: 'Shop',
        items: [
          makeFolder([makeRequest({ id: 'r1', name: 'List', method: 'POST' })], {
            id: 'f1',
            name: 'Orders',
          }),
          makeRequest({ id: 'r2', name: 'Health' }),
        ],
      }),
      makeProject({ id: 'p2', name: 'Admin' }),
    ],
  });
  ui().setExpanded('p1', true);
  ui().setExpanded('f1', true);
});

describe('Tree rendering', () => {
  it('shows an ARIA tree with levels, expansion and method badges', () => {
    render(<Tree />);
    expect(screen.getByRole('tree', { name: 'Projects' })).toBeTruthy();
    expect(row('project', 'p1').getAttribute('aria-expanded')).toBe('true');
    expect(row('project', 'p2').getAttribute('aria-expanded')).toBe('false');
    expect(row('request', 'r1').getAttribute('aria-level')).toBe('3');
    expect(row('request', 'r1').hasAttribute('aria-expanded')).toBe(false);
    expect(row('request', 'r1').textContent).toContain('POST');
    expect(row('project', 'p1').tabIndex).toBe(0);
    expect(row('request', 'r1').draggable).toBe(true);
    expect(row('project', 'p1').draggable).toBe(false);
  });

  it('shows a hint when there are no projects', () => {
    resetStores();
    render(<Tree />);
    expect(screen.getByTestId('tree-empty').textContent).toMatch(/No projects yet/);
  });
});

describe('Tree mouse interaction', () => {
  it('single click opens a preview tab; double click pins it', () => {
    render(<Tree />);
    fireEvent.click(row('request', 'r1'));
    expect(useTabs.getState().tabs).toEqual([{ projectId: 'p1', requestId: 'r1', preview: true }]);
    expect(ui().selection).toEqual({ projectId: 'p1', itemId: 'r1' });
    expect(row('request', 'r1').getAttribute('aria-selected')).toBe('true');

    fireEvent.doubleClick(row('request', 'r1'));
    expect(useTabs.getState().tabs[0]?.preview).toBe(false);
  });

  it('a click toggles folders and projects', () => {
    render(<Tree />);
    fireEvent.click(row('folder', 'f1'));
    expect(screen.queryByTestId('tree-request-r1')).toBeNull();
    fireEvent.click(row('project', 'p2'));
    expect(ui().expanded.p2).toBe(true);
    expect(ui().selection).toEqual({ projectId: 'p2', itemId: null });
  });
});

describe('Tree keyboard navigation', () => {
  it('moves with arrows, Home and End', () => {
    render(<Tree />);
    const first = row('project', 'p1');
    key(first, 'ArrowDown');
    expect(document.activeElement).toBe(row('folder', 'f1'));
    key(row('folder', 'f1'), 'End');
    expect(document.activeElement).toBe(row('project', 'p2'));
    key(row('project', 'p2'), 'ArrowUp');
    expect(document.activeElement).toBe(row('request', 'r2'));
    key(row('request', 'r2'), 'Home');
    expect(document.activeElement).toBe(first);
    expect(ui().selection).toEqual({ projectId: 'p1', itemId: null });
    key(first, 'ArrowUp'); // Nothing above the first row.
    expect(document.activeElement).toBe(first);
  });

  it('ArrowRight expands, then enters; ArrowLeft collapses, then goes to the parent', () => {
    render(<Tree />);
    key(row('project', 'p2'), 'ArrowRight');
    expect(ui().expanded.p2).toBe(true);
    key(row('project', 'p2'), 'ArrowRight'); // Expanded but empty: nowhere to go.

    key(row('folder', 'f1'), 'ArrowRight');
    expect(document.activeElement).toBe(row('request', 'r1'));
    key(row('request', 'r1'), 'ArrowRight'); // Requests have no children.
    key(row('request', 'r1'), 'ArrowLeft');
    expect(document.activeElement).toBe(row('folder', 'f1'));
    key(row('folder', 'f1'), 'ArrowLeft');
    expect(ui().expanded.f1).toBe(false);
    key(row('folder', 'f1'), 'ArrowLeft');
    expect(document.activeElement).toBe(row('project', 'p1'));
    key(row('request', 'r2'), 'ArrowLeft');
    expect(document.activeElement).toBe(row('project', 'p1'));
  });

  it('Enter pins, Space previews, and modified keys are left to global shortcuts', () => {
    render(<Tree />);
    key(row('request', 'r2'), ' ');
    expect(useTabs.getState().tabs[0]).toMatchObject({ requestId: 'r2', preview: true });
    key(row('request', 'r2'), 'Enter');
    expect(useTabs.getState().tabs[0]?.preview).toBe(false);
    key(row('folder', 'f1'), 'Enter'); // Enter on a folder does not toggle it.
    expect(ui().expanded.f1).toBe(true);
    key(row('project', 'p1'), 'ArrowDown', { ctrlKey: true });
    key(row('project', 'p1'), 'x');
    expect(ui().selection).toEqual({ projectId: 'p1', itemId: 'f1' });
  });

  it('Delete asks for confirmation', async () => {
    render(<Tree />);
    key(row('request', 'r2'), 'Delete');
    expect(ui().confirmState?.message).toBe('Delete request "Health"? This cannot be undone.');
    await act(async () => {
      ui().resolveConfirm(true);
      await Promise.resolve();
    });
    expect(findItem(items('p1'), 'r2')).toBeUndefined();
  });

  it('the context-menu key opens the row menu', () => {
    render(<Tree />);
    key(row('request', 'r2'), 'ContextMenu');
    expect(screen.getByRole('menu', { name: 'Health actions' })).toBeTruthy();
  });
});

describe('Tree context menu', () => {
  const menuFor = (el: HTMLElement) => {
    fireEvent.contextMenu(el, { clientX: 5, clientY: 5 });
    return screen.getAllByRole('menuitem').map((b) => b.dataset.testid);
  };

  it('offers create actions on folders and projects, and project-only entries', () => {
    render(<Tree />);
    expect(menuFor(row('request', 'r2'))).toEqual([
      'ctx-rename',
      'ctx-duplicate',
      'ctx-copy-curl',
      'ctx-delete',
    ]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(menuFor(row('folder', 'f1'))).toEqual([
      'ctx-new-request',
      'ctx-new-folder',
      'ctx-rename',
      'ctx-duplicate',
      'ctx-delete',
    ]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(menuFor(row('project', 'p1'))).toEqual([
      'ctx-new-request',
      'ctx-new-folder',
      'ctx-rename',
      'ctx-duplicate',
      'ctx-variables',
      'ctx-export',
      'ctx-delete',
    ]);
    expect(ui().selection).toEqual({ projectId: 'p1', itemId: null });
  });

  it('runs the chosen action', async () => {
    render(<Tree />);
    menuFor(row('folder', 'f1'));
    fireEvent.click(screen.getByTestId('ctx-new-request'));
    await screen.findByTestId('rename-input');
    expect(findParentId(items('p1'), ui().renamingId ?? '')).toBe('f1');
    act(() => {
      ui().setRenaming(null);
    });

    menuFor(row('folder', 'f1'));
    fireEvent.click(screen.getByTestId('ctx-new-folder'));
    await screen.findByTestId('rename-input');
    act(() => {
      ui().setRenaming(null);
    });

    menuFor(row('request', 'r2'));
    expect(screen.getByTestId('ctx-copy-curl').textContent).toBe('Copy as cURL (bash)');
    fireEvent.click(screen.getByTestId('ctx-copy-curl'));
    await vi.waitFor(() => {
      expect(api.http.curl).toHaveBeenCalled();
    });

    menuFor(row('request', 'r2'));
    fireEvent.click(screen.getByTestId('ctx-duplicate'));
    expect(screen.getByText('Health (copy)')).toBeTruthy();

    menuFor(row('project', 'p1'));
    fireEvent.click(screen.getByTestId('ctx-variables'));
    expect(ui().modal).toEqual({ kind: 'environments', projectId: 'p1' });
    menuFor(row('project', 'p1'));
    fireEvent.click(screen.getByTestId('ctx-export'));
    expect(ui().modal).toEqual({ kind: 'export', projectId: 'p1' });

    menuFor(row('project', 'p2'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    expect(ui().confirmState?.message).toMatch(/^Delete project "Admin"/);
  });

  it('renames inline: Enter commits, Escape cancels, blur commits', () => {
    render(<Tree />);
    menuFor(row('request', 'r2'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    const input = screen.getByTestId('rename-input');
    expect(row('request', 'r2').draggable).toBe(false);
    fireEvent.click(input); // Does not activate the row.
    fireEvent.change(input, { target: { value: 'Ping' } });
    key(input, 'Enter');
    expect(findItem(items('p1'), 'r2')?.name).toBe('Ping');
    expect(screen.queryByTestId('rename-input')).toBeNull();

    act(() => {
      ui().setRenaming('p1');
    });
    fireEvent.change(screen.getByTestId('rename-input'), { target: { value: 'Ignored' } });
    key(screen.getByTestId('rename-input'), 'Escape');
    expect(screen.getByText('Shop')).toBeTruthy();

    act(() => {
      ui().setRenaming('f1');
    });
    fireEvent.change(screen.getByTestId('rename-input'), { target: { value: 'Sales' } });
    fireEvent.blur(screen.getByTestId('rename-input'));
    expect(findItem(items('p1'), 'f1')?.name).toBe('Sales');
  });

  it('ignores navigation keys while renaming', () => {
    render(<Tree />);
    act(() => {
      ui().setRenaming('r2');
    });
    key(row('request', 'r2'), 'ArrowUp');
    expect(ui().selection).toBeNull();
  });
});

describe('Tree drag and drop', () => {
  const dataTransfer = () => ({ setData: () => undefined, effectAllowed: '', dropEffect: '' });
  const drag = (from: HTMLElement, to: HTMLElement) => {
    const dt = dataTransfer();
    fireEvent.dragStart(from, { dataTransfer: dt });
    fireEvent.dragOver(to, { dataTransfer: dt });
    fireEvent.drop(to, { dataTransfer: dt });
    fireEvent.dragEnd(from, { dataTransfer: dt });
  };

  it('drops a request into a folder', () => {
    render(<Tree />);
    drag(row('request', 'r2'), row('folder', 'f1'));
    expect(findParentId(items('p1'), 'r2')).toBe('f1');
  });

  it('drops onto a request to move beside it, and onto a project to move to its root', () => {
    render(<Tree />);
    drag(row('request', 'r2'), row('request', 'r1'));
    expect(findParentId(items('p1'), 'r2')).toBe('f1');
    drag(row('folder', 'f1'), row('project', 'p2'));
    expect(findItem(items('p2'), 'f1')).toBeDefined();
    expect(ui().expanded.p2).toBe(true);
  });

  it('highlights the drop target and clears it on leave', () => {
    render(<Tree />);
    const dt = dataTransfer();
    fireEvent.dragStart(row('request', 'r2'), { dataTransfer: dt });
    fireEvent.dragOver(row('request', 'r2'), { dataTransfer: dt }); // Not onto itself.
    expect(row('request', 'r2').className).not.toContain('drop-target');
    fireEvent.dragOver(row('folder', 'f1'), { dataTransfer: dt });
    expect(row('folder', 'f1').className).toContain('drop-target');
    fireEvent.dragLeave(row('project', 'p1'));
    expect(row('folder', 'f1').className).toContain('drop-target');
    fireEvent.dragLeave(row('folder', 'f1'));
    expect(row('folder', 'f1').className).not.toContain('drop-target');
  });

  it('ignores drags that did not start in the tree', () => {
    render(<Tree />);
    const before = items('p1');
    fireEvent.dragOver(row('folder', 'f1'), { dataTransfer: dataTransfer() });
    fireEvent.drop(row('folder', 'f1'), { dataTransfer: dataTransfer() });
    expect(items('p1')).toBe(before);
  });
});
