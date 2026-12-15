import iconUrl from '../../../resources/icon.png';
import { useUi } from '../stores/ui-store';

/** Custom title bar (the OS draws the window buttons via titleBarOverlay). */
export function TitleBar({ projectName }: { projectName: string | undefined }) {
  return (
    <header className="title-bar">
      <img src={iconUrl} width="22" height="22" alt="" className="logo" data-testid="app-logo" />
      <b>Hubble</b>
      {projectName && <span className="faint">/ {projectName}</span>}
      <button
        className="search-box"
        data-testid="open-quick-search"
        onClick={() => {
          useUi.getState().openModal({ kind: 'quick-search' });
        }}
      >
        <span>⌕ Search requests…</span>
        <kbd>Ctrl P</kbd>
      </button>
    </header>
  );
}
