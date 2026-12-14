import { useEffect, useRef } from 'react';
import type { Project } from '../../shared/models';
import { findRequest } from '../../shared/tree';
import { useTabs } from '../stores/tabs-store';
import { useWorkspace } from '../stores/workspace-store';
import { MethodBadge } from './MethodBadge';

/** Open request tabs, with dirty (●) and preview (italic) states. */
export function TabStrip({ onNew }: { onNew: () => void }) {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const { activate, close, pin } = useTabs.getState();
  const projects = useWorkspace((s) => s.projects);
  const dirty = useWorkspace((s) => s.dirty);
  const stripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const active = stripRef.current?.querySelector('.tab.active');
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom (unit tests) lacks scrollIntoView.
    active?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }, [activeId, tabs]);

  const lookup = (projectId: string, requestId: string) => {
    const project: Project | undefined = projects.find((p) => p.id === projectId);
    return project && findRequest(project.items, requestId);
  };

  return (
    <div
      ref={stripRef}
      className="tab-strip"
      role="tablist"
      aria-label="Open requests"
      data-testid="tab-strip"
      onWheel={(e) => {
        // A mouse wheel only moves vertically: scroll the strip sideways instead.
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
      }}
    >
      {tabs.map((tab) => {
        const request = lookup(tab.projectId, tab.requestId);
        if (!request) return null;
        const active = tab.requestId === activeId;
        return (
          <div
            key={tab.requestId}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={`tab${active ? ' active' : ''}${tab.preview ? ' preview' : ''}`}
            data-testid={`tab-${tab.requestId}`}
            title={request.name}
            onClick={() => {
              activate(tab.requestId);
            }}
            onDoubleClick={() => {
              pin(tab.requestId);
            }}
            onAuxClick={(e) => {
              if (e.button === 1) close(tab.requestId);
            }}
          >
            <MethodBadge method={request.method} short />
            <span className="tab-name">{request.name}</span>
            {dirty[tab.requestId] && (
              <span className="tab-dirty" aria-label="Unsaved changes" data-testid="tab-dirty">
                ●
              </span>
            )}
            <button
              className="tab-close"
              aria-label={`Close ${request.name}`}
              data-testid={`tab-close-${tab.requestId}`}
              onClick={(e) => {
                e.stopPropagation();
                close(tab.requestId);
              }}
            >
              ✕
            </button>
          </div>
        );
      })}
      <button
        className="tab-new"
        aria-label="New request"
        title="New request (Ctrl+N)"
        data-testid="tab-new"
        onClick={onNew}
      >
        +
      </button>
    </div>
  );
}
