import { EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useEffect, useMemo, useRef, useState } from 'react';
import { METHOD_PATTERN } from '../../../shared/constants';
import { STANDARD_METHODS, type RequestDefinition } from '../../../shared/models';
import { buildUrl, mergeParams, splitUrl } from '../../../shared/url';
import { useVariableExtension, useVariableScopes } from '../../hooks/useVariables';
import { copyAsCurl, useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { editorTheme } from '../editor/codemirror';
import { Menu } from '../Menu';
import { MethodBadge } from '../MethodBadge';

const normalize = (text: string): string => {
  const { url, params } = splitUrl(text);
  return buildUrl(url, params);
};

interface UrlBarProps {
  projectId: string;
  request: RequestDefinition;
  onChange: (fn: (r: RequestDefinition) => RequestDefinition) => void;
}

/** Method picker, single-line URL editor (with `{{var}}` support) and Send/Cancel. */
export function UrlBar({ projectId, request, onChange }: UrlBarProps) {
  const sending = useTabs((s) => Boolean(s.sending[request.id]));
  const { send, cancel } = useTabs.getState();
  const focusRequest = useUi((s) => s.urlFocusRequest);
  const { extension, onCreateEditor } = useVariableExtension(useVariableScopes(projectId));
  const viewRef = useRef<EditorView | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number } | null>(null);
  const [customMethod, setCustomMethod] = useState<string | null>(null);

  // Keep the typed text unless the model now means something different (e.g. a params edit).
  const derived = buildUrl(request.url, request.params);
  const [text, setText] = useState(derived);
  if (normalize(text) !== derived) setText(derived);

  useEffect(() => {
    if (focusRequest > 0) viewRef.current?.focus();
  }, [focusRequest]);

  const extensions = useMemo(
    () => [
      editorTheme,
      extension,
      // Single line: drop newlines from typing and pasting.
      EditorState.transactionFilter.of((tr) => (tr.newDoc.lines > 1 ? [] : tr)),
      EditorView.domEventHandlers({
        paste(event, view) {
          const pasted = event.clipboardData?.getData('text/plain');
          if (pasted === undefined) return false;
          event.preventDefault();
          view.dispatch(view.state.replaceSelection(pasted.replace(/\s*[\r\n]+\s*/g, '')));
          return true;
        },
      }),
      Prec.low(
        keymap.of([
          {
            key: 'Enter',
            run: () => {
              const { activeId, send: sendActive } = useTabs.getState();
              if (activeId) void sendActive(activeId);
              return true;
            },
          },
        ]),
      ),
      EditorView.contentAttributes.of({ 'aria-label': 'Request URL', 'data-testid': 'url-input' }),
    ],
    [extension],
  );

  const onText = (value: string): void => {
    setText(value);
    const { url, params } = splitUrl(value);
    onChange((r) => ({ ...r, url, params: mergeParams(params, r.params) }));
  };

  const commitCustom = (): void => {
    const method = customMethod?.trim().toUpperCase() ?? '';
    if (METHOD_PATTERN.test(method)) onChange((r) => ({ ...r, method }));
    setCustomMethod(null);
  };

  return (
    <div className="url-row">
      <div className="url-box">
        {customMethod === null ? (
          <button
            className="method-button"
            data-testid="method-button"
            aria-label={`Method ${request.method}`}
            aria-haspopup="menu"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            <MethodBadge method={request.method} /> <span className="caret">▾</span>
          </button>
        ) : (
          <input
            className="method-input"
            data-testid="method-custom-input"
            aria-label="Custom method"
            autoFocus
            value={customMethod}
            onChange={(e) => {
              setCustomMethod(e.target.value);
            }}
            onBlur={commitCustom}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitCustom();
              if (e.key === 'Escape') setCustomMethod(null);
            }}
          />
        )}
        <CodeMirror
          className="url-editor"
          value={text}
          onChange={onText}
          extensions={extensions}
          basicSetup={false}
          theme="none"
          placeholder="https://api.example.com/resource or {{base_url}}/path"
          onCreateEditor={(view) => {
            viewRef.current = view;
            onCreateEditor(view);
          }}
        />
      </div>
      {sending ? (
        <button
          className="send-button cancel"
          data-testid="cancel-button"
          onClick={() => void cancel(request.id)}
        >
          Cancel
        </button>
      ) : (
        <div className="send-split">
          <button
            className="send-button"
            data-testid="send-button"
            title="Send (Ctrl+Enter)"
            onClick={() => void send(request.id)}
          >
            Send
          </button>
          <button
            className="send-button send-more"
            data-testid="send-menu-button"
            aria-label="More send options"
            aria-haspopup="menu"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setSendMenu({ x: rect.right - 220, y: rect.bottom + 4 });
            }}
          >
            ▾
          </button>
        </div>
      )}
      {sendMenu && (
        <Menu
          label="Send options"
          x={sendMenu.x}
          y={sendMenu.y}
          onClose={() => {
            setSendMenu(null);
          }}
          items={[
            {
              label: 'Send and copy as cURL (bash)',
              testId: 'send-and-copy-curl',
              onSelect: () => void copyAsCurl(projectId, request.id, true),
            },
            {
              label: 'Copy as cURL (bash)',
              testId: 'copy-curl',
              onSelect: () => void copyAsCurl(projectId, request.id),
            },
          ]}
        />
      )}
      {menu && (
        <Menu
          label="HTTP method"
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
          }}
          items={[
            ...STANDARD_METHODS.map((method) => ({
              label: method,
              testId: `method-option-${method}`,
              onSelect: () => {
                onChange((r) => ({ ...r, method }));
              },
            })),
            {
              label: 'Custom…',
              testId: 'method-option-custom',
              onSelect: () => {
                setCustomMethod('');
              },
            },
          ]}
        />
      )}
    </div>
  );
}
