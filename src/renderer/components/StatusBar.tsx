import type { UpdateState } from '../../shared/models';
import { api } from '../api';
import { flushPendingWrites } from '../stores/tabs-store';
import { useUi } from '../stores/ui-store';

function describe(state: UpdateState): string {
  switch (state.state) {
    case 'dev':
      return 'Updates off (development build)';
    case 'disabled':
      return 'Automatic updates off';
    case 'idle':
      return 'Up to date';
    case 'checking':
      return 'Checking for updates…';
    case 'available':
      return `Downloading update ${state.version}…`;
    case 'downloaded':
      return `↻ Update ${state.version} ready — restart`;
    case 'error':
      return 'Update check failed';
  }
}

/** Bottom bar: readiness, app version, update state and a Settings shortcut. */
export function StatusBar({ version, update }: { version: string; update: UpdateState }) {
  return (
    <footer className="status-bar" data-testid="status-bar">
      <span>
        <span className="status-dot" /> Ready
      </span>
      <span data-testid="app-version">v{version}</span>
      {update.state === 'downloaded' ? (
        <button
          className="link-button update"
          data-testid="update-restart"
          onClick={() => void flushPendingWrites().then(() => api().updates.install())}
        >
          {describe(update)}
        </button>
      ) : (
        <span
          className={update.state === 'error' ? 'update-error' : undefined}
          data-testid="update-state"
          title={update.state === 'error' ? update.message : undefined}
        >
          {describe(update)}
        </span>
      )}
      <button
        className="link-button push-right"
        data-testid="status-settings"
        onClick={() => {
          useUi.getState().openModal({ kind: 'settings' });
        }}
      >
        Settings
      </button>
    </footer>
  );
}
