import { useUi } from '../stores/ui-store';

/** Custom title bar (the OS draws the window buttons via titleBarOverlay). */
export function TitleBar({ projectName }: { projectName: string | undefined }) {
  return (
    <header className="title-bar">
      <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" className="logo">
        <defs>
          <linearGradient id="hubble-logo" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--accent)" />
            <stop offset="1" stopColor="var(--accent-2)" />
          </linearGradient>
        </defs>
        <circle cx="12" cy="12" r="6.5" fill="url(#hubble-logo)" />
        <ellipse
          cx="12"
          cy="12"
          rx="11"
          ry="4"
          fill="none"
          stroke="var(--accent-2)"
          strokeWidth="1.3"
          transform="rotate(-20 12 12)"
        />
      </svg>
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
