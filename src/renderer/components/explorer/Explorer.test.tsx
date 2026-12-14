import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Explorer } from './Explorer';

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [makeProject({ id: 'p1', items: [makeRequest({ id: 'r1', name: 'Users' })] })],
  });
});

const openAddMenu = () => {
  fireEvent.click(screen.getByTestId('explorer-add'));
};

describe('Explorer', () => {
  it('renders the env picker, filter and tree at the given width', () => {
    render(<Explorer width={280} />);
    expect(screen.getByTestId('explorer').style.width).toBe('280px');
    expect(screen.getByTestId('env-picker')).toBeTruthy();
    expect(screen.getByTestId('tree-project-p1')).toBeTruthy();
  });

  it('filters the tree as you type', () => {
    render(<Explorer width={200} />);
    fireEvent.change(screen.getByTestId('explorer-filter'), { target: { value: 'nothing' } });
    expect(useUi.getState().filter).toBe('nothing');
    expect(screen.getByTestId('tree-empty').textContent).toBe('No requests match the filter.');
  });

  it('+ menu creates projects, folders and requests', async () => {
    render(<Explorer width={200} />);
    openAddMenu();
    fireEvent.click(screen.getByTestId('add-project'));
    await screen.findByTestId(/^tree-project-(?!p1)/);
    expect(useWorkspace.getState().projects).toHaveLength(2);

    openAddMenu();
    fireEvent.click(screen.getByTestId('add-folder'));
    openAddMenu();
    fireEvent.click(screen.getByTestId('add-request'));
    await screen.findAllByTestId(/^tree-request-/);
    const kinds = useWorkspace.getState().projects.flatMap((p) => p.items.map((i) => i.kind));
    expect(kinds.sort()).toEqual(['folder', 'request', 'request']);
  });

  it('+ menu opens the import dialog and closes on Escape', () => {
    render(<Explorer width={200} />);
    openAddMenu();
    fireEvent.click(screen.getByTestId('add-import'));
    expect(useUi.getState().modal).toEqual({ kind: 'import' });

    openAddMenu();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
