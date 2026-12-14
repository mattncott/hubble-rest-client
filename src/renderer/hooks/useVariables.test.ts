import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeEnvironment, makeProject, variable } from '../../../test/support/builders';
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
