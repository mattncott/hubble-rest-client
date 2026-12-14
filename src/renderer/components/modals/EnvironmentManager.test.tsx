import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { applyTheme, THEMES } from '../../themes/apply-theme';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { EnvironmentManager } from './EnvironmentManager';

let api: FakeApi;
const envs = () => useWorkspace.getState().environments;

beforeEach(() => {
  api = installFakeApi();
  applyTheme('hubble-dark');
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        name: 'Shop',
        variables: [variable('base', 'http://shop')],
        items: [makeRequest({ id: 'r1' })],
      }),
    ],
    environments: [
      makeEnvironment({
        id: 'dev',
        name: 'Dev',
        color: '#112233',
        variables: [variable('k', 'v')],
      }),
      makeEnvironment({ id: 'prod', name: 'Prod' }),
    ],
  });
  useUi.getState().openModal({ kind: 'environments' });
});

describe('EnvironmentManager', () => {
  it('opens on the first environment and edits its name, colour and variables', () => {
    render(<EnvironmentManager />);
    expect(screen.getByTestId('env-list-dev').className).toContain('active');
    expect(screen.queryByTestId('env-list-project')).toBeNull();

    fireEvent.change(screen.getByTestId('env-name'), { target: { value: 'Development' } });
    fireEvent.change(screen.getByTestId('env-color'), { target: { value: '#abcdef' } });
    fireEvent.change(screen.getByTestId('env-vars-row-0-value'), { target: { value: 'v2' } });
    expect(envs()[0]).toMatchObject({
      name: 'Development',
      color: '#abcdef',
      variables: [variable('k', 'v2')],
    });
  });

  it('shows the theme colour for an environment without one', () => {
    render(<EnvironmentManager />);
    fireEvent.click(screen.getByTestId('env-list-prod'));
    expect(screen.getByTestId('env-color')).toHaveProperty(
      'value',
      THEMES['hubble-dark']?.tokens['text-faint'].toLowerCase(),
    );
  });

  it('creates a new environment and selects it', async () => {
    render(<EnvironmentManager />);
    fireEvent.click(screen.getByTestId('env-new'));
    await waitFor(() => {
      expect(envs().map((e) => e.name)).toEqual(['Dev', 'Prod', 'Environment 3']);
    });
    expect(screen.getByTestId('env-name')).toHaveProperty('value', 'Environment 3');
    expect(api.env.save).toHaveBeenCalled();
  });

  it('selects the new environment before its save finishes', () => {
    // Regression: typing straight after "New" renamed the previous environment on slow machines.
    api.env.save.mockReturnValue(new Promise(() => undefined));
    render(<EnvironmentManager />);
    fireEvent.click(screen.getByTestId('env-new'));
    expect(screen.getByTestId('env-name')).toHaveProperty('value', 'Environment 3');
  });

  it('deletes after confirmation and selects another environment', async () => {
    render(<EnvironmentManager />);
    fireEvent.click(screen.getByTestId('env-delete'));
    expect(useUi.getState().confirmState?.message).toBe(
      'Delete environment "Dev"? This cannot be undone.',
    );
    await act(async () => {
      useUi.getState().resolveConfirm(true);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId('env-name')).toHaveProperty('value', 'Prod');
    });
    expect(api.env.delete).toHaveBeenCalledWith('dev');
  });

  it('keeps the environment when the delete is cancelled', async () => {
    render(<EnvironmentManager />);
    fireEvent.click(screen.getByTestId('env-delete'));
    await act(async () => {
      useUi.getState().resolveConfirm(false);
      await Promise.resolve();
    });
    expect(envs()).toHaveLength(2);
  });

  it('edits project variables when opened for a project', () => {
    render(<EnvironmentManager projectId="p1" />);
    expect(screen.getByTestId('env-list-project').textContent).toContain('Shop');
    fireEvent.change(screen.getByTestId('project-vars-row-0-value'), {
      target: { value: 'http://new' },
    });
    expect(useWorkspace.getState().projects[0]?.variables).toEqual([
      variable('base', 'http://new'),
    ]);

    fireEvent.click(screen.getByTestId('env-list-dev'));
    expect(screen.getByTestId('env-name')).toBeTruthy();
    fireEvent.click(screen.getByTestId('env-list-project'));
    expect(screen.getByTestId('project-vars-table')).toBeTruthy();
  });

  it('offers the active tab’s project, or the selected one', () => {
    useTabs.getState().open('p1', 'r1', true);
    const { unmount } = render(<EnvironmentManager />);
    expect(screen.getByTestId('env-list-project')).toBeTruthy();
    unmount();

    useTabs.setState({ tabs: [], activeId: null });
    useUi.getState().select({ projectId: 'p1', itemId: null });
    render(<EnvironmentManager />);
    expect(screen.getByTestId('env-list-project')).toBeTruthy();
  });

  it('invites you to create an environment when there are none', () => {
    resetStores();
    render(<EnvironmentManager />);
    expect(screen.getByText(/Create an environment/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('environment-manager-close'));
    expect(useUi.getState().modal).toBeNull();
  });
});
