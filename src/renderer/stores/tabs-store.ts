import { create } from 'zustand';
import { unresolvedLabel } from '../../shared/inline';
import type {
  HistoryEntry,
  Id,
  OpenTab,
  Project,
  ResponseResult,
  SourceTokens,
} from '../../shared/models';
import { findRequest, newId } from '../../shared/tree';
import { api, errorText } from '../api';
import { useUi } from './ui-store';
import { useWorkspace } from './workspace-store';

export interface Tab extends OpenTab {
  /** A preview tab is replaced by the next single-click; editing or double-click pins it. */
  preview: boolean;
}

interface TabsState {
  tabs: Tab[];
  activeId: Id | null;
  /** Last response per request, in memory only. */
  responses: Record<Id, ResponseResult>;
  /** In-flight send id per request. */
  sending: Record<Id, string>;
  /** A past response being viewed instead of the latest one. */
  viewing: Record<Id, HistoryEntry>;
  /** Requests with an OAuth token flow in progress (survives switching tabs). */
  authorizing: Record<Id, true>;

  restore: (openTabs: OpenTab[], activeId: Id | null) => void;
  open: (projectId: Id, requestId: Id, pinned: boolean) => void;
  pin: (requestId: Id) => void;
  close: (requestId: Id) => void;
  activate: (requestId: Id) => void;
  cycle: (step: 1 | -1) => void;
  /** Drops tabs whose request no longer exists, and follows requests moved to another project. */
  sync: (projects: Project[]) => void;
  /** `copyCurl`: also copy the request exactly as sent (with its generated values) as curl. */
  send: (requestId: Id, options?: { copyCurl?: boolean }) => Promise<void>;
  cancel: (requestId: Id) => Promise<void>;
  /** Shows a history entry for the request, or the latest response again when null. */
  viewHistory: (requestId: Id, entry: HistoryEntry | null) => void;
  setAuthorizing: (requestId: Id, on: boolean) => void;
}

function without<T>(record: Record<Id, T>, key: Id): Record<Id, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}

/** Shown in place of the previous response once the user cancels a send. */
function cancelledResult(): ResponseResult {
  return {
    status: 0,
    statusText: '',
    headers: [],
    bodyText: '',
    contentType: '',
    sizeBytes: 0,
    timeMs: 0,
    truncated: false,
    unresolved: [],
    error: 'Request cancelled',
  };
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let pendingPersist: (() => Promise<void>) | undefined;

/** Saves open tabs to settings (debounced) so they survive a restart. */
function persist(tabs: Tab[], activeId: Id | null): void {
  clearTimeout(persistTimer);
  pendingPersist = () => {
    pendingPersist = undefined;
    return useWorkspace.getState().updateSettings({
      // The settings schema caps persisted tabs at 200.
      openTabs: tabs.slice(0, 200).map(({ requestId, projectId }) => ({ requestId, projectId })),
      activeTabRequestId: activeId,
    });
  };
  persistTimer = setTimeout(() => void pendingPersist?.(), 300);
}

/** True while an open-tabs save is waiting on its debounce timer. */
export function hasPendingPersist(): boolean {
  return pendingPersist !== undefined;
}

/** Writes every debounced save now: projects, environments and open tabs. */
export async function flushPendingWrites(): Promise<void> {
  clearTimeout(persistTimer);
  await Promise.all([useWorkspace.getState().flush(), pendingPersist?.()]);
}

export const useTabs = create<TabsState>()((set, get) => {
  const update = (tabs: Tab[], activeId: Id | null): void => {
    set({ tabs, activeId });
    persist(tabs, activeId);
  };

  return {
    tabs: [],
    activeId: null,
    responses: {},
    sending: {},
    viewing: {},
    authorizing: {},

    restore(openTabs, activeId) {
      const tabs = openTabs.map((t) => ({ ...t, preview: false }));
      set({
        tabs,
        activeId: tabs.some((t) => t.requestId === activeId)
          ? activeId
          : (tabs[0]?.requestId ?? null),
      });
      get().sync(useWorkspace.getState().projects);
    },

    open(projectId, requestId, pinned) {
      const { tabs } = get();
      const existing = tabs.find((t) => t.requestId === requestId);
      if (existing) {
        update(
          pinned && existing.preview
            ? tabs.map((t) => (t === existing ? { ...t, preview: false } : t))
            : tabs,
          requestId,
        );
        return;
      }
      const tab: Tab = { projectId, requestId, preview: !pinned };
      const previewIndex = tabs.findIndex((t) => t.preview);
      update(previewIndex === -1 ? [...tabs, tab] : tabs.with(previewIndex, tab), requestId);
    },

    pin(requestId) {
      const { tabs, activeId } = get();
      if (tabs.some((t) => t.requestId === requestId && t.preview)) {
        update(
          tabs.map((t) => (t.requestId === requestId ? { ...t, preview: false } : t)),
          activeId,
        );
      }
    },

    close(requestId) {
      const { tabs, activeId } = get();
      const index = tabs.findIndex((t) => t.requestId === requestId);
      if (index === -1) return;
      const rest = tabs.filter((t) => t.requestId !== requestId);
      const nextActive =
        activeId === requestId
          ? (rest[Math.min(index, rest.length - 1)]?.requestId ?? null)
          : activeId;
      void get().cancel(requestId);
      set((s) => ({ responses: without(s.responses, requestId) }));
      update(rest, nextActive);
    },

    activate(requestId) {
      update(get().tabs, requestId);
    },

    cycle(step) {
      const { tabs, activeId } = get();
      if (tabs.length === 0) return;
      const index = tabs.findIndex((t) => t.requestId === activeId);
      const next = tabs[(index + step + tabs.length) % tabs.length];
      if (next) update(tabs, next.requestId);
    },

    sync(projects) {
      const { tabs, activeId } = get();
      const locate = (requestId: Id): Id | undefined =>
        projects.find((p) => findRequest(p.items, requestId))?.id;
      const next = tabs.flatMap((t) => {
        const projectId = locate(t.requestId);
        if (!projectId) return [];
        return [projectId === t.projectId ? t : { ...t, projectId }];
      });
      const changed = next.length !== tabs.length || next.some((t, i) => t !== tabs[i]);
      if (!changed) return;
      const stillActive = next.some((t) => t.requestId === activeId);
      update(next, stillActive ? activeId : (next[0]?.requestId ?? null));
    },

    async send(requestId, { copyCurl = false } = {}) {
      const tab = get().tabs.find((t) => t.requestId === requestId);
      if (!tab || get().sending[requestId]) return;
      const workspace = useWorkspace.getState();
      const project = workspace.projects.find((p) => p.id === tab.projectId);
      const request = project && findRequest(project.items, requestId);
      if (!request) return;

      const sendId = newId();
      set((s) => ({
        sending: { ...s.sending, [requestId]: sendId },
        viewing: without(s.viewing, requestId),
      }));
      try {
        // The engine reads project/environment variables from disk: write pending edits first.
        await workspace.flush();
        // Cancelled while flushing: never start the request.
        if (get().sending[requestId] !== sendId) return;
        const response = await api().http.send({
          sendId,
          projectId: tab.projectId,
          request,
          ...(copyCurl ? { withCurl: true } : {}),
        });
        // Refreshed OAuth tokens are stored on their requests even if the send was cancelled.
        const { tokens } = response;
        if (tokens) storeTokens({ projectId: tab.projectId, requestId, tokens });
        for (const source of response.sourceTokens ?? []) storeTokens(source);
        // A cancelled (or superseded) send is discarded: no response, no warning, no copy.
        if (get().sending[requestId] === sendId) {
          set((s) => ({ responses: { ...s.responses, [requestId]: response } }));
          if (response.unresolved.length > 0) {
            useUi
              .getState()
              .toast(
                'warning',
                `Unresolved variables: ${response.unresolved.map((n) => `{{${unresolvedLabel(n, (id) => findRequest(project.items, id)?.name)}}}`).join(', ')}`,
              );
          }
          if (copyCurl) await copyText(response.curl, response.curlError ?? response.error);
        }
      } catch (err) {
        useUi.getState().toast('error', `Send failed: ${errorText(err)}`);
      } finally {
        set((s) => {
          return s.sending[requestId] === sendId ? { sending: without(s.sending, requestId) } : s;
        });
      }
    },

    async cancel(requestId) {
      const sendId = get().sending[requestId];
      if (!sendId) return;
      set((s) => ({
        sending: without(s.sending, requestId),
        responses: { ...s.responses, [requestId]: cancelledResult() },
      }));
      await api().http.cancel(sendId);
    },

    setAuthorizing(requestId, on) {
      set((s) => ({
        authorizing: on
          ? { ...s.authorizing, [requestId]: true }
          : without(s.authorizing, requestId),
      }));
    },

    viewHistory(requestId, entry) {
      set((s) => ({
        viewing: entry ? { ...s.viewing, [requestId]: entry } : without(s.viewing, requestId),
      }));
    },
  };
});

/**
 * Copies the request, resolved like a send, as a curl command. With `thenSend` it is sent and
 * the command copied is the request as sent (the same generated values).
 */
export async function copyAsCurl(projectId: Id, requestId: Id, thenSend = false): Promise<void> {
  if (thenSend) {
    await useTabs.getState().send(requestId, { copyCurl: true });
    return;
  }
  const workspace = useWorkspace.getState();
  const project = workspace.projects.find((p) => p.id === projectId);
  const request = project && findRequest(project.items, requestId);
  if (!request) return;
  try {
    await workspace.flush(); // Variables are read from disk, as for a send.
    await copyText(await api().http.curl({ projectId, request }));
  } catch (err) {
    useUi.getState().toast('error', `Could not copy as cURL: ${errorText(err)}`);
  }
}

/** Stores OAuth tokens a send refreshed on the request they belong to. */
export function storeTokens({ projectId, requestId, tokens }: SourceTokens): void {
  useWorkspace
    .getState()
    .updateRequest(projectId, requestId, (r) =>
      r.auth.type === 'oauth2' ? { ...r, auth: { ...r.auth, ...tokens } } : r,
    );
}

/** Copies a curl command; never throws (the clipboard refuses an unfocused window). */
async function copyText(
  command: string | undefined,
  reason = 'the request was not sent',
): Promise<void> {
  try {
    if (command === undefined) throw new Error(reason);
    await navigator.clipboard.writeText(command);
    useUi.getState().toast('success', 'Copied as cURL');
  } catch (err) {
    useUi.getState().toast('error', `Could not copy as cURL: ${errorText(err)}`);
  }
}

/** Keep tabs in step with tree changes (deletes and cross-project moves). */
useWorkspace.subscribe((state, prev) => {
  if (state.projects !== prev.projects && state.loaded) useTabs.getState().sync(state.projects);
});
