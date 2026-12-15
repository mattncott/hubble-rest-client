import { create } from 'zustand';
import { TOAST_DURATION_MS } from '../../shared/constants';
import type { Id } from '../../shared/models';

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  action?: { label: string; run: () => void };
}

export type ModalState =
  | { kind: 'settings' }
  | { kind: 'environments'; projectId?: Id }
  | { kind: 'import' }
  | { kind: 'export'; projectId?: Id }
  | { kind: 'quick-search' }
  | { kind: 'cookies' };

/** A selected explorer row: a project (`itemId` null) or an item inside it. */
export interface Selection {
  projectId: Id;
  itemId: Id | null;
}

interface ConfirmState {
  message: string;
  confirmLabel: string;
  resolve: (ok: boolean) => void;
}

interface UiState {
  toasts: Toast[];
  modal: ModalState | null;
  confirmState: ConfirmState | null;
  selection: Selection | null;
  /** Id of the project or tree item being renamed inline. */
  renamingId: Id | null;
  filter: string;
  envPickerOpen: boolean;
  /** Explorer rows that are expanded (projects and folders). */
  expanded: Record<Id, boolean>;
  /** Bumped to ask the URL bar to take focus (Ctrl+L). */
  urlFocusRequest: number;

  toast: (kind: ToastKind, message: string, action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
  openModal: (modal: ModalState) => void;
  closeModal: () => void;
  confirm: (message: string, confirmLabel?: string) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;
  select: (selection: Selection | null) => void;
  setRenaming: (id: Id | null) => void;
  setFilter: (filter: string) => void;
  setEnvPickerOpen: (open: boolean) => void;
  setExpanded: (id: Id, expanded: boolean) => void;
  focusUrlBar: () => void;
}

let nextToastId = 1;

export const useUi = create<UiState>()((set, get) => ({
  toasts: [],
  modal: null,
  confirmState: null,
  selection: null,
  renamingId: null,
  filter: '',
  envPickerOpen: false,
  expanded: {},
  urlFocusRequest: 0,

  toast(kind, message, action) {
    const id = nextToastId++;
    const toast: Toast = action ? { id, kind, message, action } : { id, kind, message };
    set((s) => ({ toasts: [...s.toasts, toast] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, TOAST_DURATION_MS);
  },
  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  openModal(modal) {
    set({ modal });
  },
  closeModal() {
    set({ modal: null });
  },
  confirm(message, confirmLabel = 'Delete') {
    get().confirmState?.resolve(false);
    return new Promise((resolve) => {
      set({ confirmState: { message, confirmLabel, resolve } });
    });
  },
  resolveConfirm(ok) {
    get().confirmState?.resolve(ok);
    set({ confirmState: null });
  },
  select(selection) {
    set({ selection });
  },
  setRenaming(renamingId) {
    set({ renamingId });
  },
  setFilter(filter) {
    set({ filter });
  },
  setEnvPickerOpen(envPickerOpen) {
    set({ envPickerOpen });
  },
  setExpanded(id, expanded) {
    set((s) => ({ expanded: { ...s.expanded, [id]: expanded } }));
  },
  focusUrlBar() {
    set((s) => ({ urlFocusRequest: s.urlFocusRequest + 1 }));
  },
}));
