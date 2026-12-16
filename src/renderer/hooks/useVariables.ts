import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { sourceLabel } from '../../shared/dynamic';
import type { Id, Project, Variable } from '../../shared/models';
import { findRequest } from '../../shared/tree';
import type { VariableScope } from '../../shared/variables';
import { setVariableScopes, variableExtension } from '../components/editor/codemirror';
import { useWorkspace } from '../stores/workspace-store';

/**
 * Resolution scopes for a project: project variables first, then the active environment.
 * A dynamic variable's `value` is replaced by its label ("Generated: UUID"), which editors show.
 */
export function useVariableScopes(projectId: Id | undefined): VariableScope[] {
  const projectVariables = useWorkspace(
    (s) => s.projects.find((p) => p.id === projectId)?.variables,
  );
  const env = useWorkspace((s) =>
    s.environments.find((e) => e.id === s.settings.activeEnvironmentId),
  );
  // A string, so typing in a request (a new projects array) does not rebuild the scopes.
  const names = useWorkspace((s) => {
    const ids = [...(projectVariables ?? []), ...(env?.variables ?? [])].flatMap((v) =>
      v.source?.kind === 'response' ? [v.source.requestId] : [],
    );
    return JSON.stringify(Object.fromEntries(ids.map((id) => [id, requestName(s.projects, id)])));
  });
  return useMemo(() => {
    const byId = JSON.parse(names) as Record<Id, string | undefined>;
    const label = (variables: Variable[]): Variable[] =>
      variables.map((v) =>
        v.source
          ? {
              ...v,
              value: sourceLabel(
                v.source,
                v.source.kind === 'response' ? byId[v.source.requestId] : undefined,
              ),
            }
          : v,
      );
    const scopes: VariableScope[] = [];
    if (projectVariables) scopes.push({ name: 'Project', variables: label(projectVariables) });
    if (env) scopes.push({ name: env.name, variables: label(env.variables) });
    return scopes;
  }, [projectVariables, env, names]);
}

/** The name of a request in any project. */
export function requestName(projects: Project[], requestId: Id): string | undefined {
  for (const p of projects) {
    const found = findRequest(p.items, requestId);
    if (found) return found.name;
  }
  return undefined;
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
