import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  makeEnvironment,
  makeProject,
  makeRequest,
  variable,
} from '../../../test/support/builders';
import { installFakeApi, resetStores } from '../../../test/support/renderer';
import { useWorkspace } from '../stores/workspace-store';
import { useVariableExtension, useVariableScopes } from './useVariables';

const useEnvironment = (id: string | null) => {
  act(() => {
    useWorkspace.setState((s) => ({ settings: { ...s.settings, activeEnvironmentId: id } }));
  });
};

let view: EditorView | undefined;

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [makeProject({ id: 'p1', variables: [variable('base', 'http://project')] })],
    environments: [
      makeEnvironment({ id: 'dev', name: 'Dev', variables: [variable('token', 'dev')] }),
      makeEnvironment({ id: 'prod', name: 'Prod', variables: [variable('host', 'prod')] }),
    ],
    settings: { activeEnvironmentId: 'dev' },
  });
});

afterEach(() => {
  view?.destroy();
  view = undefined;
});

describe('useVariableScopes', () => {
  it('labels dynamic variables with their kind and source request', () => {
    const source = makeRequest({ id: 'src', name: 'Create User' });
    act(() => {
      useWorkspace.setState({
        projects: [
          makeProject({
            id: 'p1',
            items: [source],
            variables: [
              variable('id', 'x', { source: { kind: 'generated', generator: 'uuid' } }),
              variable('user', 'x', {
                source: {
                  kind: 'response',
                  requestId: 'src',
                  from: 'body',
                  path: '$.id',
                  policy: 'always',
                  maxAge: 0,
                  maxAgeUnit: 'seconds',
                },
              }),
            ],
          }),
        ],
      });
    });
    const { result } = renderHook(() => useVariableScopes('p1'));
    expect(result.current[0]?.variables.map((v) => v.value)).toEqual([
      'Generated: UUID',
      'From response: Create User',
    ]);
    const before = result.current;
    // Editing a request does not rebuild the scopes; renaming the source request does.
    act(() => {
      useWorkspace.getState().updateRequest('p1', 'src', (r) => ({ ...r, url: 'http://y' }));
    });
    expect(result.current).toBe(before);
    act(() => {
      useWorkspace.getState().updateRequest('p1', 'src', (r) => ({ ...r, name: 'Login' }));
    });
    expect(result.current[0]?.variables[1]?.value).toBe('From response: Login');
  });

  it('puts project variables before the active environment', () => {
    const { result } = renderHook(() => useVariableScopes('p1'));
    expect(result.current.map((s) => s.name)).toEqual(['Project', 'Dev']);
    expect(result.current[0]?.variables).toEqual([variable('base', 'http://project')]);
  });

  it('has no project scope for an unknown project and no environment scope when none is active', () => {
    useEnvironment(null);
    const { result } = renderHook(() => useVariableScopes(undefined));
    expect(result.current).toEqual([]);
  });
});

describe('useVariableExtension', () => {
  it('sends the scopes to the editor on creation and again when the environment changes', () => {
    const { result } = renderHook(() => useVariableExtension(useVariableScopes('p1')));
    const editor = new EditorView({
      state: EditorState.create({
        doc: '{{base}} {{host}}',
        extensions: [result.current.extension],
      }),
      parent: document.body,
    });
    view = editor;
    const resolved = () => [...document.querySelectorAll('.cm-var')].map((el) => el.textContent);

    act(() => {
      result.current.onCreateEditor(editor);
    });
    expect(resolved()).toEqual(['{{base}}']);

    useEnvironment('prod');
    expect(resolved()).toEqual(['{{base}}', '{{host}}']);
  });
});
