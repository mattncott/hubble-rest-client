import { useEffect } from 'react';
import { findRequest } from '../../shared/tree';
import { beautifyBody } from '../components/request/BodyEditor';
import { newRequest, renameSelected } from '../components/explorer/actions';
import { useTabs } from '../stores/tabs-store';
import { useUi } from '../stores/ui-store';
import { useWorkspace } from '../stores/workspace-store';

function activeRequest() {
  const { tabs, activeId } = useTabs.getState();
  const tab = tabs.find((t) => t.requestId === activeId);
  if (!tab) return undefined;
  const project = useWorkspace.getState().projects.find((p) => p.id === tab.projectId);
  const request = project && findRequest(project.items, tab.requestId);
  return request ? { tab, request } : undefined;
}

/** Global keyboard shortcuts (ui-design.md §3, except the v1.1 cURL item). */
export function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const ui = useUi.getState();
      const tabs = useTabs.getState();
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // Dialogs opened from a field (an inline tag's settings) are not in the store.
      const modalOpen =
        ui.modal !== null ||
        ui.confirmState !== null ||
        document.querySelector('[aria-modal="true"]') !== null;

      let handled = true;
      if (ctrl && key === 'enter' && !modalOpen) {
        const active = activeRequest();
        if (active) void tabs.send(active.tab.requestId);
      } else if (ctrl && !e.shiftKey && key === 's') {
        void useWorkspace.getState().flush();
      } else if (ctrl && !e.shiftKey && key === 'n' && !modalOpen) {
        void newRequest();
      } else if (ctrl && !e.shiftKey && key === 'w') {
        if (tabs.activeId) tabs.close(tabs.activeId);
      } else if (ctrl && key === 'tab') {
        tabs.cycle(e.shiftKey ? -1 : 1);
      } else if (ctrl && !e.shiftKey && key === 'p' && (!modalOpen || ui.modal !== null)) {
        // Replaces a dialog of the store, but would open behind one that is not in it.
        ui.openModal({ kind: 'quick-search' });
      } else if (ctrl && !e.shiftKey && key === 'e') {
        ui.closeModal();
        ui.setEnvPickerOpen(true);
      } else if (ctrl && !e.shiftKey && key === 'l' && !modalOpen) {
        ui.focusUrlBar();
      } else if (ctrl && e.shiftKey && key === 'f' && !modalOpen) {
        const active = activeRequest();
        const body = active && beautifyBody(active.request.body);
        if (active && body) {
          useWorkspace
            .getState()
            .updateRequest(active.tab.projectId, active.request.id, (r) => ({ ...r, body }));
        }
      } else if (e.key === 'F2' && !modalOpen && ui.renamingId === null) {
        renameSelected();
      } else {
        handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}
