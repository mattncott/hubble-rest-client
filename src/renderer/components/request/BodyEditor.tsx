import { json } from '@codemirror/lang-json';
import { Prec, type Extension } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';
import type { Body, MultipartField, RawLanguage, RequestDefinition } from '../../../shared/models';
import { api, errorText } from '../../api';
import { useVariableExtension } from '../../hooks/useVariables';
import { useUi } from '../../stores/ui-store';
import { editorTheme, highlighting, jsonLinter } from '../editor/codemirror';
import { SingleLineInput } from '../editor/SingleLineInput';
import { beautifyJson, findJsonError } from '../editor/json';
import { KeyValueTable } from '../KeyValueTable';

type EditableBodyType = Exclude<Body['type'], 'unsupported'>;

const LABELS: Record<EditableBodyType, string> = {
  none: 'None',
  json: 'JSON',
  raw: 'Raw',
  graphql: 'GraphQL',
  'form-urlencoded': 'Form URL Encoded',
  multipart: 'Multipart Form',
  binary: 'Binary File',
};

const LANGUAGES: Record<RawLanguage, string> = {
  text: 'Text',
  xml: 'XML',
  html: 'HTML',
  javascript: 'JavaScript',
};

const JSON_LANGUAGE: Extension[] = [json(), jsonLinter];
const PLAIN: Extension[] = [];
const BLANK_FIELD: MultipartField = { key: '', value: '', enabled: true, kind: 'text' };

/** A fresh body of `type`, keeping text or fields from the current body where they fit. */
function convertBody(current: Body, type: EditableBodyType): Body {
  const text = current.type === 'json' || current.type === 'raw' ? current.text : '';
  switch (type) {
    case 'json':
      return { type, text };
    case 'raw':
      return { type, language: 'text', text };
    case 'graphql':
      return { type, query: '', variables: '' };
    case 'form-urlencoded':
      return { type, fields: current.type === 'form-urlencoded' ? current.fields : [] };
    case 'multipart':
      return {
        type,
        fields:
          current.type === 'form-urlencoded'
            ? current.fields.map((f) => ({ ...f, kind: 'text' as const }))
            : [],
      };
    case 'binary':
      return { type, filePath: '' };
    case 'none':
      return { type };
  }
}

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

  if (body.type === 'unsupported') {
    return (
      <div className="notice" data-testid="body-unsupported">
        This body type was imported from another tool and is not supported yet. It is kept unchanged
        and exported back as-is, but it cannot be edited here and is not sent with the request.
      </div>
    );
  }

  const setBody = (next: Body): void => {
    onChange((r) => ({ ...r, body: next }));
  };

  return (
    <div className="editor-panel">
      <div className="toolbar">
        <div className="row-inline">
          <select
            className="select"
            aria-label="Body type"
            data-testid="body-type"
            value={body.type}
            onChange={(e) => {
              const type = e.target.value as EditableBodyType;
              onChange((r) => ({
                ...r,
                // GraphQL is sent as a POST; a GET cannot carry its body.
                method: type === 'graphql' && r.method === 'GET' ? 'POST' : r.method,
                body: convertBody(r.body, type),
              }));
            }}
          >
            {(Object.keys(LABELS) as EditableBodyType[]).map((t) => (
              <option key={t} value={t}>
                {LABELS[t]}
              </option>
            ))}
          </select>
          {body.type === 'raw' && (
            <select
              className="select"
              aria-label="Raw language"
              data-testid="body-raw-language"
              value={body.language}
              onChange={(e) => {
                setBody({ ...body, language: e.target.value as RawLanguage });
              }}
            >
              {(Object.keys(LANGUAGES) as RawLanguage[]).map((l) => (
                <option key={l} value={l}>
                  {LANGUAGES[l]}
                </option>
              ))}
            </select>
          )}
        </div>
        {body.type === 'json' && (
          <button
            className="link-button"
            data-testid="beautify-button"
            title="Beautify (Ctrl+Shift+F)"
            onClick={() => {
              const next = beautifyBody(body);
              if (next) setBody(next);
            }}
          >
            Beautify
          </button>
        )}
      </div>
      {body.type === 'json' && (
        <BodyCode
          projectId={projectId}
          testId="body-editor"
          language={JSON_LANGUAGE}
          value={body.text}
          onChange={(text) => {
            setBody({ type: 'json', text });
          }}
        />
      )}
      {body.type === 'raw' && (
        <BodyCode
          projectId={projectId}
          testId="body-raw-editor"
          language={PLAIN}
          value={body.text}
          onChange={(text) => {
            onChange((r) => (r.body.type === 'raw' ? { ...r, body: { ...r.body, text } } : r));
          }}
        />
      )}
      {body.type === 'graphql' && (
        <div className="graphql-editors">
          <div className="graphql-section">
            <div className="section-label">Query</div>
            <BodyCode
              projectId={projectId}
              testId="body-graphql-query"
              language={PLAIN}
              value={body.query}
              onChange={(query) => {
                onChange((r) =>
                  r.body.type === 'graphql' ? { ...r, body: { ...r.body, query } } : r,
                );
              }}
            />
          </div>
          <div className="graphql-section">
            <div className="section-label">Variables (JSON)</div>
            <BodyCode
              projectId={projectId}
              testId="body-graphql-variables"
              language={JSON_LANGUAGE}
              value={body.variables}
              onChange={(variables) => {
                onChange((r) =>
                  r.body.type === 'graphql' ? { ...r, body: { ...r.body, variables } } : r,
                );
              }}
            />
          </div>
        </div>
      )}
      {body.type === 'form-urlencoded' && (
        <div className="table-scroll">
          <KeyValueTable
            projectId={projectId}
            rows={body.fields}
            testId="form"
            keyPlaceholder="Field"
            onChange={(fields) => {
              setBody({ type: 'form-urlencoded', fields });
            }}
          />
        </div>
      )}
      {body.type === 'multipart' && (
        <div className="table-scroll">
          <KeyValueTable<MultipartField>
            projectId={projectId}
            rows={body.fields}
            testId="multipart"
            keyPlaceholder="Field"
            blank={BLANK_FIELD}
            onChange={(fields) => {
              setBody({ type: 'multipart', fields });
            }}
            renderValue={(row, edit, id) => (
              <div className="kv-file-cell">
                <select
                  className="kv-kind"
                  aria-label="Field type"
                  data-testid={`${id}-kind`}
                  value={row.kind}
                  onChange={(e) => {
                    edit({ kind: e.target.value as MultipartField['kind'], value: '' });
                  }}
                >
                  <option value="text">Text</option>
                  <option value="file">File</option>
                </select>
                {row.kind === 'text' ? (
                  <SingleLineInput
                    projectId={projectId}
                    className="kv-input mono"
                    value={row.value}
                    placeholder="Value"
                    label="Value"
                    testId={`${id}-value`}
                    onChange={(value) => {
                      edit({ value });
                    }}
                  />
                ) : (
                  <FileButton
                    path={row.value}
                    testId={`${id}-file`}
                    onPick={(value) => {
                      edit({ value });
                    }}
                  />
                )}
              </div>
            )}
          />
        </div>
      )}
      {body.type === 'binary' && (
        <div className="form-grid">
          <label htmlFor="body-binary-file">File</label>
          <FileButton
            path={body.filePath}
            testId="body-binary-file"
            onPick={(filePath) => {
              setBody({ type: 'binary', filePath });
            }}
          />
        </div>
      )}
      {body.type === 'none' && <div className="empty-state">This request has no body.</div>}
    </div>
  );
}

/** A body code editor with `{{var}}` support (each editor binds its own variable scopes). */
function BodyCode({
  projectId,
  testId,
  language,
  value,
  onChange,
}: {
  projectId: string;
  testId: string;
  language: Extension[];
  value: string;
  onChange: (text: string) => void;
}) {
  const { extension, onCreateEditor, dialog } = useVariableExtension(projectId);
  const extensions = useMemo(
    () => [
      editorTheme,
      highlighting,
      ...language,
      extension,
      // Leave Ctrl+Enter to the global "send" shortcut instead of inserting a line.
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true }])),
    ],
    [extension, language],
  );
  return (
    <>
      <CodeMirror
        className="code-editor"
        data-testid={testId}
        value={value}
        height="100%"
        theme="none"
        extensions={extensions}
        onCreateEditor={onCreateEditor}
        basicSetup={{ highlightActiveLine: false, autocompletion: false }}
        onChange={onChange}
      />
      {dialog}
    </>
  );
}

/** Asks main for a file through the native dialog; shows the chosen path. */
function FileButton({
  path,
  testId,
  onPick,
}: {
  path: string;
  testId: string;
  onPick: (path: string) => void;
}) {
  const pick = async (): Promise<void> => {
    try {
      const picked = await api().files.pick();
      if (picked) onPick(picked);
    } catch (err) {
      useUi.getState().toast('error', `Could not choose a file: ${errorText(err)}`);
    }
  };
  return (
    <button
      id={testId}
      className="button file-pick mono"
      title={path || 'Choose file'}
      data-testid={testId}
      onClick={() => void pick()}
    >
      {path || 'Choose file…'}
    </button>
  );
}
