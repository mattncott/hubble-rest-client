import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  createElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { sourceLabel } from '../../shared/dynamic';
import type { Id, Project, Variable, VariableSource } from '../../shared/models';
import { findRequest, forEachRequest } from '../../shared/tree';
import type { VariableScope } from '../../shared/variables';
import {
  editedTag,
  editTag,
  setRequestNames,
  setVariableScopes,
  tagSource,
  updateEditedTag,
  variableExtension,
} from '../components/editor/codemirror';
import { DynamicVariableEditor } from '../components/modals/DynamicVariableEditor';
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

/** Names per project object, as every field of a request asks for them after every edit. */
const namesCache = new WeakMap<Project, string>();

/** The names of a project's requests by id, as JSON. */
function namesOf(project: Project | undefined): string {
  if (!project) return '{}';
  let json = namesCache.get(project);
  if (json === undefined) {
    const entries: [Id, string][] = [];
    forEachRequest(project.items, (r) => entries.push([r.id, r.name]));
    json = JSON.stringify(Object.fromEntries(entries));
    namesCache.set(project, json);
  }
  return json;
}

/**
 * CodeMirror `{{var}}` and inline tag support for a field of a request in `projectId`. Pass
 * `onCreateEditor` to the editor so it receives the scopes and request names on creation and
 * whenever they change, and render `dialog` (the settings of the tag being edited) next to it.
 */
export function useVariableExtension(projectId: Id | undefined): {
  extension: Extension;
  onCreateEditor: (view: EditorView) => void;
  dialog: ReactNode;
} {
  const scopes = useVariableScopes(projectId);
  // A string, so an edit that renames nothing does not update the editor.
  const namesJson = useWorkspace((s) => namesOf(s.projects.find((p) => p.id === projectId)));
  const effects = useMemo(
    () => [
      setVariableScopes.of(scopes),
      setRequestNames.of(JSON.parse(namesJson) as Record<Id, string>),
    ],
    [scopes, namesJson],
  );
  const viewRef = useRef<EditorView | null>(null);
  const [editing, setEditing] = useState<{ view: EditorView; source: VariableSource } | null>(null);

  useEffect(() => {
    viewRef.current?.dispatch({ effects });
  }, [effects]);

  const onCreateEditor = useCallback(
    (view: EditorView) => {
      viewRef.current = view;
      view.dispatch({ effects });
    },
    [effects],
  );

  const extension = useMemo(
    () => [
      variableExtension,
      EditorView.updateListener.of(({ view, state, startState, docChanged }) => {
        const range = state.field(editedTag);
        if (!docChanged && range === startState.field(editedTag)) return;
        const source = range && tagSource(state, range);
        setEditing(source ? { view, source } : null);
      }),
    ],
    [],
  );

  const dialog =
    editing &&
    createPortal(
      createElement(DynamicVariableEditor, {
        // A test names the tag itself in its errors: it has no variable name.
        variable: { key: '', value: '', secret: false, enabled: true, source: editing.source },
        projectId: projectId ?? null,
        inline: true,
        onChange: (next) => {
          updateEditedTag(editing.view, next);
        },
        onClose: () => {
          editing.view.dispatch({ effects: editTag.of(null) });
        },
      }),
      document.body,
    );
  return { extension, onCreateEditor, dialog };
}
