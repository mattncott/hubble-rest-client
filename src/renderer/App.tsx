import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MAX_EXPANDED_IDS } from '../shared/constants';
import type { UpdateState } from '../shared/models';
import { api } from './api';
import { ActivityBar } from './components/ActivityBar';
import { newRequest } from './components/explorer/actions';
import { Explorer } from './components/explorer/Explorer';
import { ConfirmDialog } from './components/modals/ConfirmDialog';
import { CookiesModal } from './components/modals/CookiesModal';
import { EnvironmentManager } from './components/modals/EnvironmentManager';
import { ExportDialog } from './components/modals/ExportDialog';
import { ImportDialog } from './components/modals/ImportDialog';
import { QuickSearch } from './components/modals/QuickSearch';
import { SettingsModal } from './components/modals/SettingsModal';
import { RequestPane } from './components/request/RequestPane';
import { ResponsePane } from './components/response/ResponsePane';
import { Splitter } from './components/Splitter';
import { StatusBar } from './components/StatusBar';
import { TitleBar } from './components/TitleBar';
import { Toasts } from './components/Toasts';
import { useShortcuts } from './hooks/useShortcuts';
import { flushPendingWrites, hasPendingPersist, useTabs } from './stores/tabs-store';
import { useUi } from './stores/ui-store';
import { hasPendingWrites, useWorkspace } from './stores/workspace-store';
import { applyTheme } from './themes/apply-theme';

const STACK_QUERY = '(max-width: 1099px)';
const SIDEBAR_MIN = 200;
const SIDEBAR_MAX = 480;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function useStacked(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(STACK_QUERY);
      query.addEventListener('change', notify);
      return () => {
        query.removeEventListener('change', notify);
      };
    },
    () => window.matchMedia(STACK_QUERY).matches,
  );
}

export function App() {
  const loaded = useWorkspace((s) => s.loaded);
  const settings = useWorkspace((s) => s.settings);
  const modal = useUi((s) => s.modal);
  const activeProjectId = useTabs((s) => s.tabs.find((t) => t.requestId === s.activeId)?.projectId);
  const activeProjectName = useWorkspace(
    (s) => s.projects.find((p) => p.id === activeProjectId)?.name,
  );
  const stacked = useStacked();
  const [version, setVersion] = useState('');
  const [update, setUpdate] = useState<UpdateState>({ state: 'idle' });
  const [sidebar, setSidebar] = useState(settings.sidebarWidth);
  const [ratio, setRatio] = useState(settings.requestPaneRatio);
  const workspaceRef = useRef<HTMLDivElement>(null);
  // Splitters commit after the drag; read the latest sizes from a ref, not a stale closure.
  const layoutRef = useRef({ sidebar, ratio });
  useEffect(() => {
    layoutRef.current = { sidebar, ratio };
  }, [sidebar, ratio]);

  useShortcuts();

  useEffect(() => {
    let cancelled = false;
    let stopSavingExpanded = (): void => undefined;
    void (async () => {
      await useWorkspace.getState().load();
      // Unmounted while loading (StrictMode mounts twice). TS cannot see the cleanup set it.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
      if (cancelled) return;
      const loadedSettings = useWorkspace.getState().settings;
      setSidebar(loadedSettings.sidebarWidth);
      setRatio(loadedSettings.requestPaneRatio);
      useTabs.getState().restore(loadedSettings.openTabs, loadedSettings.activeTabRequestId);
      const { expandedIds } = loadedSettings;
      const first = useWorkspace.getState().projects[0];
      if (expandedIds) {
        useUi.setState({ expanded: Object.fromEntries(expandedIds.map((id) => [id, true])) });
      } else if (first) useUi.getState().setExpanded(first.id, true);
      // Expanded projects and folders survive a restart.
      stopSavingExpanded = useUi.subscribe((s, prev) => {
        if (s.expanded === prev.expanded) return;
        const ids = Object.keys(s.expanded).filter((id) => s.expanded[id]);
        void useWorkspace.getState().updateSettings({ expandedIds: ids.slice(-MAX_EXPANDED_IDS) });
      });
    })();
    void api()
      .app.info()
      .then((info) => {
        setVersion(info.version);
      });
    void api().updates.getState().then(setUpdate);
    const stopUpdates = api().events.onUpdateState((state) => {
      setUpdate(state);
      if (state.state === 'downloaded') {
        useUi.getState().toast('info', `Update ${state.version} is ready.`, {
          label: 'Restart to update',
          run: () => void flushPendingWrites().then(() => api().updates.install()),
        });
      }
    });
    return () => {
      cancelled = true;
      stopUpdates();
      stopSavingExpanded();
    };
  }, []);

  // Debounced saves would be lost on close: hold the close, write them, then close again.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!hasPendingWrites() && !hasPendingPersist()) return;
      e.preventDefault();
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Electron cancels a close only via returnValue.
      e.returnValue = false;
      void flushPendingWrites().then(() => {
        window.close();
      });
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, []);

  useEffect(() => {
    applyTheme(settings.themeId);
  }, [settings.themeId]);

  const commitLayout = (): void => {
    const { sidebar: sidebarWidth, ratio: requestPaneRatio } = layoutRef.current;
    void useWorkspace.getState().updateSettings({ sidebarWidth, requestPaneRatio });
  };

  const resizePanes = (delta: number): void => {
    const box = workspaceRef.current?.getBoundingClientRect();
    const size = stacked ? box?.height : box?.width;
    if (size) setRatio((r) => clamp(r + delta / size, 0.2, 0.8));
  };

  if (!loaded) return <div className="app-loading">Loading…</div>;

  return (
    <div className="app">
      <TitleBar projectName={activeProjectName} />
      <main className="main">
        <ActivityBar />
        <Explorer width={sidebar} />
        <Splitter
          orientation="vertical"
          label="Resize explorer"
          testId="splitter-explorer"
          onDrag={(d) => {
            setSidebar((w) => clamp(w + d, SIDEBAR_MIN, SIDEBAR_MAX));
          }}
          onCommit={commitLayout}
        />
        <div ref={workspaceRef} className={`workspace${stacked ? ' stacked' : ''}`}>
          <div className="workspace-pane" style={{ flexBasis: `${ratio * 100}%` }}>
            <RequestPane onNewRequest={() => void newRequest()} />
          </div>
          <Splitter
            orientation={stacked ? 'horizontal' : 'vertical'}
            label="Resize request and response panes"
            testId="splitter-panes"
            onDrag={resizePanes}
            onCommit={commitLayout}
          />
          <div className="workspace-pane" style={{ flexBasis: `${(1 - ratio) * 100}%` }}>
            <ResponsePane />
          </div>
        </div>
      </main>
      <StatusBar version={version} update={update} />

      {modal?.kind === 'settings' && <SettingsModal />}
      {modal?.kind === 'environments' && <EnvironmentManager projectId={modal.projectId} />}
      {modal?.kind === 'import' && <ImportDialog />}
      {modal?.kind === 'export' && <ExportDialog projectId={modal.projectId} />}
      {modal?.kind === 'quick-search' && <QuickSearch />}
      {modal?.kind === 'cookies' && <CookiesModal />}
      <ConfirmDialog />
      <Toasts />
    </div>
  );
}
