import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Id } from '../../shared/models';
import type { VariableScope } from '../../shared/variables';
import { setVariableScopes, variableExtension } from '../components/editor/codemirror';
import { useWorkspace } from '../stores/workspace-store';

/** Resolution scopes for a project: project variables first, then the active environment. */
export function useVariableScopes(projectId: Id | undefined): VariableScope[] {
  const projectVariables = useWorkspace(
    (s) => s.projects.find((p) => p.id === projectId)?.variables,
  );
  const env = useWorkspace((s) =>
    s.environments.find((e) => e.id === s.settings.activeEnvironmentId),
  );
  return useMemo(() => {
    const scopes: VariableScope[] = [];
    if (projectVariables) scopes.push({ name: 'Project', variables: projectVariables });
    if (env) scopes.push({ name: env.name, variables: env.variables });
    return scopes;
  }, [projectVariables, env]);
}

/**
 * CodeMirror `{{var}}` support bound to live scopes. Pass `onCreateEditor` to the editor so
 * it receives the scopes on creation and whenever they change (e.g. switching environment).
 */
export function useVariableExtension(scopes: VariableScope[]): {
  extension: Extension;
  onCreateEditor: (view: EditorView) => void;
} {
  const viewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: setVariableScopes.of(scopes) });
  }, [scopes]);

  const onCreateEditor = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      view.dispatch({ effects: setVariableScopes.of(scopes) });
    },
    [scopes],
  );
  return { extension: variableExtension, onCreateEditor };
}
