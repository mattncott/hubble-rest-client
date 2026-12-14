import { json } from '@codemirror/lang-json';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useState } from 'react';
import type { ResponseResult } from '../../../shared/models';
import { api, errorText } from '../../api';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { editorTheme, highlighting } from '../editor/codemirror';
import { formatBytes, formatMs, isJsonType, prettyJson } from './format';
import { StatusPill } from './StatusPill';

type SubTab = 'preview' | 'headers' | 'raw';

const readOnly = [EditorState.readOnly.of(true), EditorView.editable.of(false)];
const jsonViewer = [editorTheme, highlighting, json(), ...readOnly];
const textViewer = [editorTheme, EditorView.lineWrapping, ...readOnly];

/** Status row, then Preview / Headers / Raw for the active tab's last response. */
export function ResponsePane() {
  const activeId = useTabs((s) => s.activeId);
  const response = useTabs((s) => (s.activeId ? s.responses[s.activeId] : undefined));
  const sending = useTabs((s) => (s.activeId ? Boolean(s.sending[s.activeId]) : false));

  return (
    <section className="pane response-pane" aria-label="Response" data-testid="response-pane">
      <div className="tab-strip tab-strip-blank" />
      <div className="status-row" aria-live="polite" data-testid="response-status">
        {sending ? (
          <span className="chip">Sending…</span>
        ) : response ? (
          <>
            <StatusPill
              status={response.status}
              statusText={response.statusText}
              {...(response.error ? { error: response.error } : {})}
            />
            <span className="chip" data-testid="response-time">
              {formatMs(response.timeMs)}
            </span>
            {!response.error && (
              <span className="chip" data-testid="response-size">
                {formatBytes(response.sizeBytes)}
              </span>
            )}
          </>
        ) : (
          <span className="muted">No response yet</span>
        )}
      </div>
      {response && !sending ? (
        <ResponseBody key={activeId} response={response} />
      ) : (
        <div className="empty-state">
          {sending ? (
            'Waiting for response…'
          ) : (
            <p className="hint">
              Press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> to send the request.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function ResponseBody({ response }: { response: ResponseResult }) {
  const [tab, setTab] = useState<SubTab>('preview');

  if (response.error) {
    return (
      <div className="notice notice-error" data-testid="response-error">
        {response.error}
      </div>
    );
  }

  return (
    <>
      <div className="sub-tabs" role="tablist" aria-label="Response sections">
        {(['preview', 'headers', 'raw'] as const).map((id) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={`sub-tab${tab === id ? ' active' : ''}`}
            data-testid={`response-tab-${id}`}
            onClick={() => {
              setTab(id);
            }}
          >
            {id === 'preview' ? 'Preview' : id === 'headers' ? 'Headers' : 'Raw'}
            {id === 'headers' && <span className="badge">{response.headers.length}</span>}
          </button>
        ))}
      </div>
      {response.truncated && (
        <div className="notice" data-testid="response-truncated">
          The body is larger than 50 MB and was truncated for display.
        </div>
      )}
      <div className="pane-body" role="tabpanel">
        {tab === 'preview' && <Preview response={response} />}
        {tab === 'headers' && <HeadersTable headers={response.headers} />}
        {tab === 'raw' &&
          (response.bodyBase64 === undefined ? (
            <CodeMirror
              className="code-editor"
              data-testid="response-raw"
              value={response.bodyText}
              height="100%"
              theme="none"
              extensions={textViewer}
            />
          ) : (
            <div className="empty-state">Binary content ({formatBytes(response.sizeBytes)}).</div>
          ))}
      </div>
    </>
  );
}

function Preview({ response }: { response: ResponseResult }) {
  const { contentType, bodyBase64, bodyText } = response;
  const mime = contentType.split(';')[0]?.trim() ?? '';
  // SVG arrives as text; an <img> never runs its scripts, so it is safe to preview.
  const image =
    mime.startsWith('image/') &&
    (bodyBase64 !== undefined
      ? `data:${mime};base64,${bodyBase64}`
      : mime === 'image/svg+xml'
        ? `data:${mime};charset=utf-8,${encodeURIComponent(bodyText)}`
        : undefined);
  if (image) {
    return (
      <div className="image-preview">
        <img src={image} alt="Response" data-testid="response-image" />
      </div>
    );
  }
  if (bodyBase64 !== undefined) {
    return <BinaryPreview response={response} />;
  }
  const pretty = isJsonType(contentType) || /^\s*[[{]/.test(bodyText) ? prettyJson(bodyText) : null;
  return (
    <CodeMirror
      className="code-editor"
      data-testid="response-preview"
      value={pretty ?? bodyText}
      height="100%"
      theme="none"
      extensions={pretty === null ? textViewer : jsonViewer}
      basicSetup={{
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        autocompletion: false,
      }}
    />
  );
}

function BinaryPreview({ response }: { response: ResponseResult }) {
  const save = async (): Promise<void> => {
    const ext = /\/([a-z0-9.+-]+)/i.exec(response.contentType)?.[1]?.split('+')[0] ?? 'bin';
    try {
      const path = await api().http.saveBody({
        base64: response.bodyBase64 ?? '',
        fileName: `response.${ext}`,
      });
      if (path) useUi.getState().toast('success', `Saved to ${path}`);
    } catch (err) {
      useUi.getState().toast('error', `Could not save: ${errorText(err)}`);
    }
  };
  return (
    <div className="empty-state" data-testid="response-binary">
      <p>
        Binary content · {response.contentType || 'unknown type'} ·{' '}
        {formatBytes(response.sizeBytes)}
      </p>
      <button className="button" data-testid="save-body-button" onClick={() => void save()}>
        Save to file
      </button>
    </div>
  );
}

function HeadersTable({ headers }: { headers: [string, string][] }) {
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(headers.map(([k, v]) => `${k}: ${v}`).join('\n'));
      useUi.getState().toast('success', 'Headers copied');
    } catch (err) {
      useUi.getState().toast('error', `Could not copy: ${errorText(err)}`);
    }
  };
  return (
    <div className="table-scroll">
      <div className="toolbar">
        <span className="muted">{headers.length} headers</span>
        <button className="link-button" data-testid="copy-headers" onClick={() => void copy()}>
          Copy
        </button>
      </div>
      <table className="headers-table" data-testid="response-headers">
        <tbody>
          {headers.map(([key, value], i) => (
            <tr key={i}>
              <th scope="row" className="mono">
                {key}
              </th>
              <td className="mono">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
