import { json } from '@codemirror/lang-json';
import { Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';
import type { Body, RequestDefinition } from '../../../shared/models';
import { useVariableExtension, useVariableScopes } from '../../hooks/useVariables';
import { useUi } from '../../stores/ui-store';
import { editorTheme, highlighting, jsonLinter } from '../editor/codemirror';
import { beautifyJson, findJsonError } from '../editor/json';
import { KeyValueTable } from '../KeyValueTable';

type EditableBodyType = 'none' | 'json' | 'form-urlencoded';

const LABELS: Record<EditableBodyType, string> = {
  none: 'None',
  json: 'JSON',
  'form-urlencoded': 'Form URL Encoded',
};

/** Beautifies a JSON body in place; shows a toast instead when the JSON is invalid. */
export function beautifyBody(body: Body): Body | null {
  if (body.type !== 'json') return null;
  const error = findJsonError(body.text);
  if (error) {
    useUi.getState().toast('error', `Cannot beautify: ${error.message}`);
    return null;
  }
  return { type: 'json', text: beautifyJson(body.text) };
}

interface BodyEditorProps {
  projectId: string;
  request: RequestDefinition;
  onChange: (fn: (r: RequestDefinition) => RequestDefinition) => void;
}

export function BodyEditor({ projectId, request, onChange }: BodyEditorProps) {
  const { body } = request;
  const { extension, onCreateEditor } = useVariableExtension(useVariableScopes(projectId));
  const extensions = useMemo(
    () => [
      editorTheme,
      highlighting,
      json(),
      jsonLinter,
      extension,
      // Leave Ctrl+Enter to the global "send" shortcut instead of inserting a line.
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true }])),
    ],
    [extension],
  );

  if (body.type === 'unsupported') {
    return (
      <div className="notice" data-testid="body-unsupported">
        This body type was imported from another tool and is not supported yet. It is kept unchanged
        and exported back as-is, but it cannot be edited here and is not sent with the request.
      </div>
    );
  }

  const setType = (type: EditableBodyType): void => {
    onChange((r) => {
      const current = r.body;
      const next: Body =
        type === 'json'
          ? { type: 'json', text: current.type === 'json' ? current.text : '' }
          : type === 'form-urlencoded'
            ? {
                type: 'form-urlencoded',
                fields: current.type === 'form-urlencoded' ? current.fields : [],
              }
            : { type: 'none' };
      return { ...r, body: next };
    });
  };

  return (
    <div className="editor-panel">
      <div className="toolbar">
        <select
          className="select"
          aria-label="Body type"
          data-testid="body-type"
          value={body.type}
          onChange={(e) => {
            setType(e.target.value as EditableBodyType);
          }}
        >
          {(Object.keys(LABELS) as EditableBodyType[]).map((t) => (
            <option key={t} value={t}>
              {LABELS[t]}
            </option>
          ))}
        </select>
        {body.type === 'json' && (
          <button
            className="link-button"
            data-testid="beautify-button"
            title="Beautify (Ctrl+Shift+F)"
            onClick={() => {
              const next = beautifyBody(body);
              if (next) onChange((r) => ({ ...r, body: next }));
            }}
          >
            Beautify
          </button>
        )}
      </div>
      {body.type === 'json' && (
        <CodeMirror
          className="code-editor"
          data-testid="body-editor"
          value={body.text}
          height="100%"
          theme="none"
          extensions={extensions}
          onCreateEditor={onCreateEditor}
          basicSetup={{ highlightActiveLine: false, autocompletion: false }}
          onChange={(text) => {
            onChange((r) => ({ ...r, body: { type: 'json', text } }));
          }}
        />
      )}
      {body.type === 'form-urlencoded' && (
        <div className="table-scroll">
          <KeyValueTable
            rows={body.fields}
            testId="form"
            keyPlaceholder="Field"
            onChange={(fields) => {
              onChange((r) => ({ ...r, body: { type: 'form-urlencoded', fields } }));
            }}
          />
        </div>
      )}
      {body.type === 'none' && <div className="empty-state">This request has no body.</div>}
    </div>
  );
}
