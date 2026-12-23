import { useState } from 'react';
import type { RequestDefinition } from '../../../shared/models';
import { findRequest } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useWorkspace } from '../../stores/workspace-store';
import { KeyValueTable } from '../KeyValueTable';
import { TabStrip } from '../TabStrip';
import { AuthEditor } from './AuthEditor';
import { BodyEditor } from './BodyEditor';
import { UrlBar } from './UrlBar';

type SubTab = 'params' | 'body' | 'auth' | 'headers' | 'docs';

/** Tabs, URL bar and the Params / Body / Auth / Headers / Docs editors for the active request. */
export function RequestPane({ onNewRequest }: { onNewRequest: () => void }) {
  const activeTab = useTabs((s) => s.tabs.find((t) => t.requestId === s.activeId));
  const request = useWorkspace((s) => {
    if (!activeTab) return undefined;
    const project = s.projects.find((p) => p.id === activeTab.projectId);
    return project && findRequest(project.items, activeTab.requestId);
  });

  return (
    <section className="pane request-pane" aria-label="Request" data-testid="request-pane">
      <TabStrip onNew={onNewRequest} />
      {activeTab && request ? (
        <RequestEditor key={request.id} projectId={activeTab.projectId} request={request} />
      ) : (
        <div className="empty-state" data-testid="request-empty">
          <p>No request open.</p>
          <p className="hint">
            Pick one in the explorer, or press <kbd>Ctrl</kbd>+<kbd>N</kbd> to create one.
          </p>
        </div>
      )}
    </section>
  );
}

function RequestEditor({ projectId, request }: { projectId: string; request: RequestDefinition }) {
  const [tab, setTab] = useState<SubTab>(request.body.type !== 'none' ? 'body' : 'params');
  const onChange = (fn: (r: RequestDefinition) => RequestDefinition): void => {
    useWorkspace.getState().updateRequest(projectId, request.id, fn);
    useTabs.getState().pin(request.id);
  };

  const enabledHeaders = request.headers.filter((h) => h.enabled && h.key).length;
  const enabledParams = request.params.filter((p) => p.enabled && p.key).length;
  const tabs: { id: SubTab; label: string; dot?: boolean; count?: number }[] = [
    { id: 'params', label: 'Params', count: enabledParams },
    { id: 'body', label: 'Body', dot: request.body.type !== 'none' },
    { id: 'auth', label: 'Auth', dot: request.auth.type !== 'none' },
    { id: 'headers', label: 'Headers', count: enabledHeaders },
    { id: 'docs', label: 'Docs', dot: Boolean(request.docs) },
  ];

  return (
    <>
      <UrlBar projectId={projectId} request={request} onChange={onChange} />
      <div className="sub-tabs" role="tablist" aria-label="Request sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`sub-tab${tab === t.id ? ' active' : ''}`}
            data-testid={`request-tab-${t.id}`}
            onClick={() => {
              setTab(t.id);
            }}
          >
            {t.label}
            {t.dot && <span className="indicator" aria-label="has content" />}
            {t.count ? <span className="badge">{t.count}</span> : null}
          </button>
        ))}
      </div>
      <div className="pane-body" role="tabpanel">
        {tab === 'params' && (
          <div className="table-scroll">
            <KeyValueTable
              projectId={projectId}
              rows={request.params}
              testId="params"
              onChange={(params) => {
                onChange((r) => ({ ...r, params }));
              }}
            />
          </div>
        )}
        {tab === 'headers' && (
          <div className="table-scroll">
            <KeyValueTable
              projectId={projectId}
              rows={request.headers}
              testId="headers"
              keyPlaceholder="Header"
              onChange={(headers) => {
                onChange((r) => ({ ...r, headers }));
              }}
            />
          </div>
        )}
        {tab === 'body' && (
          <BodyEditor projectId={projectId} request={request} onChange={onChange} />
        )}
        {tab === 'auth' && (
          <AuthEditor projectId={projectId} request={request} onChange={onChange} />
        )}
        {tab === 'docs' && (
          <textarea
            className="docs-editor"
            aria-label="Documentation (Markdown)"
            placeholder="Describe this request (Markdown)…"
            data-testid="docs-editor"
            value={request.docs ?? ''}
            onChange={(e) => {
              const docs = e.target.value;
              onChange((r) => {
                const next = { ...r };
                if (docs) next.docs = docs;
                else delete next.docs;
                return next;
              });
            }}
          />
        )}
      </div>
    </>
  );
}
