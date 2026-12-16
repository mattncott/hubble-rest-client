import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFolder, makeProject, makeRequest } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import type { ResponseSource, Variable, VariableSource } from '../../../shared/models';
import { findRequest } from '../../../shared/tree';
import { useWorkspace } from '../../stores/workspace-store';
import { DynamicVariableEditor } from './DynamicVariableEditor';

let api: FakeApi;

const response: ResponseSource = {
  kind: 'response',
  requestId: '',
  from: 'body',
  path: '$',
  policy: 'expired',
  maxAge: 5,
  maxAgeUnit: 'minutes',
};

beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        name: 'One',
        items: [makeFolder([makeRequest({ id: 'login', name: 'Login' })], { name: 'Auth' })],
      }),
      makeProject({ id: 'p2', name: 'Two', items: [makeRequest({ id: 'other', name: 'Other' })] }),
    ],
  });
});

/** Renders the editor, re-rendering with each change like VariablesTable does. */
function setup(
  source: VariableSource,
  extra: Partial<Variable> = {},
  projectId: string | null = null,
) {
  let variable = { key: 'v', value: '', secret: false, enabled: true, ...extra, source };
  const onClose = vi.fn();
  const onChange = vi.fn((next: VariableSource) => {
    variable = { ...variable, source: next };
    view.rerender(
      <DynamicVariableEditor
        variable={variable}
        projectId={projectId}
        onChange={onChange}
        onClose={onClose}
      />,
    );
  });
  const view = render(
    <DynamicVariableEditor
      variable={variable}
      projectId={projectId}
      onChange={onChange}
      onClose={onClose}
    />,
  );
  return { source: () => variable.source, onClose };
}

describe('DynamicVariableEditor: generated', () => {
  it('edits date-time and integer settings', () => {
    const { source } = setup({ kind: 'generated', generator: 'datetime' });
    fireEvent.change(screen.getByTestId('dynamic-format'), { target: { value: 'yyyy' } });
    fireEvent.change(screen.getByTestId('dynamic-utc'), { target: { value: 'local' } });
    const offset = screen.getByTestId('dynamic-offset');
    // Typing "-5": the lone "-" is kept as typed (not turned into 0), then "-5" is committed.
    fireEvent.change(offset, { target: { value: '-' } });
    expect(offset).toHaveProperty('value', '-');
    expect(source()).not.toHaveProperty('offset');
    fireEvent.change(offset, { target: { value: '-2' } });
    expect(offset).toHaveProperty('value', '-2');
    fireEvent.change(offset, { target: { value: '-2.7' } });
    fireEvent.blur(offset);
    expect(offset).toHaveProperty('value', '-2');
    fireEvent.change(screen.getByTestId('dynamic-offset-unit'), { target: { value: 'hours' } });
    expect(source()).toEqual({
      kind: 'generated',
      generator: 'datetime',
      format: 'yyyy',
      utc: false,
      offset: -2,
      offsetUnit: 'hours',
    });
    fireEvent.change(screen.getByTestId('dynamic-generator'), { target: { value: 'integer' } });
    fireEvent.change(screen.getByTestId('dynamic-min'), { target: { value: '5' } });
    fireEvent.change(screen.getByTestId('dynamic-max'), { target: { value: '99999999999999' } });
    expect(source()).toEqual({ kind: 'generated', generator: 'integer', min: 5, max: 1e12 });
  });

  it('tests the value, masking secrets, and shows errors', async () => {
    const { onClose } = setup({ kind: 'generated', generator: 'uuid' }, { secret: true });
    fireEvent.click(screen.getByTestId('dynamic-test'));
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-test-result').textContent).toBe('••••••••');
    });
    expect(api.vars.test).toHaveBeenCalledWith({
      projectId: null,
      variable: expect.objectContaining({
        key: 'v',
        source: { kind: 'generated', generator: 'uuid' },
      }) as unknown,
    });
    api.vars.test.mockRejectedValueOnce(new Error('Variable {{v}}: boom'));
    fireEvent.click(screen.getByTestId('dynamic-test'));
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-test-result').textContent).toBe('Variable {{v}}: boom');
    });
    fireEvent.click(screen.getByTestId('dynamic-done'));
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DynamicVariableEditor: from response', () => {
  it('picks a request of any project for environments, and edits the source', async () => {
    const { source } = setup(response);
    const options = [...screen.getByTestId('dynamic-request').querySelectorAll('option')];
    expect(options.map((o) => o.textContent)).toEqual([
      'Choose a request…',
      'Auth / Login',
      'Other',
    ]);
    expect(screen.getByTestId('dynamic-jsonpath-help').textContent).toContain('..name');
    fireEvent.change(screen.getByTestId('dynamic-request'), { target: { value: 'login' } });
    fireEvent.change(screen.getByTestId('dynamic-path'), { target: { value: '$.token' } });
    fireEvent.change(screen.getByTestId('dynamic-max-age'), { target: { value: '30' } });
    fireEvent.change(screen.getByTestId('dynamic-max-age-unit'), { target: { value: 'seconds' } });
    fireEvent.change(screen.getByTestId('dynamic-from'), { target: { value: 'header' } });
    expect(screen.queryByTestId('dynamic-jsonpath-help')).toBeNull();
    fireEvent.change(screen.getByTestId('dynamic-policy'), { target: { value: 'never' } });
    expect(screen.queryByTestId('dynamic-max-age')).toBeNull();
    expect(source()).toEqual({
      ...response,
      requestId: 'login',
      path: '$.token',
      maxAge: 30,
      maxAgeUnit: 'seconds',
      from: 'header',
      policy: 'never',
    });
    const tokens = { accessToken: 'new', refreshToken: 'r2', expiresAt: 5 };
    api.vars.test.mockResolvedValueOnce({
      value: 'tested',
      sourceTokens: [{ projectId: 'p1', requestId: 'login', tokens }],
    });
    useWorkspace.getState().updateRequest('p1', 'login', (r) => ({
      ...r,
      auth: {
        type: 'oauth2',
        grantType: 'client_credentials',
        accessTokenUrl: '',
        authUrl: '',
        clientId: '',
        clientSecret: '',
        scope: '',
        redirectUri: '',
        clientAuth: 'body',
        accessToken: 'old',
        refreshToken: 'r1',
        expiresAt: 1,
        headerPrefix: 'Bearer',
      },
    }));
    fireEvent.click(screen.getByTestId('dynamic-test'));
    await waitFor(() => {
      expect(screen.getByTestId('dynamic-test-result').textContent).toBe('tested');
    });
    // Tokens the source send refreshed are stored on the source request.
    await waitFor(() => {
      const project = useWorkspace.getState().projects.find((p) => p.id === 'p1');
      expect(project && findRequest(project.items, 'login')?.auth).toMatchObject(tokens);
    });
  });

  it('limits project variables to their project and says when history is off', () => {
    resetStores({
      projects: [
        makeProject({ id: 'p1', items: [makeRequest({ name: 'Mine' })] }),
        makeProject({ id: 'p2', items: [makeRequest({ name: 'Theirs' })] }),
      ],
      settings: { saveHistory: false },
    });
    setup(response, {}, 'p1');
    const options = [...screen.getByTestId('dynamic-request').querySelectorAll('option')];
    expect(options.map((o) => o.textContent)).toEqual(['Choose a request…', 'Mine']);
    expect(screen.getByTestId('dynamic-history-off').textContent).toContain('sent every time');
  });
});
