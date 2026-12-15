import { useState } from 'react';
import { api, errorText } from '../../api';
import { THEMES } from '../../themes/apply-theme';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Modal } from '../Modal';

export function SettingsModal() {
  const settings = useWorkspace((s) => s.settings);
  const update = useWorkspace((s) => s.updateSettings);
  const close = useUi((s) => s.closeModal);
  const [timeout, setTimeoutText] = useState(String(settings.requestTimeoutMs));

  const commitTimeout = (): void => {
    // A blank field means "no change", not 0 (Number('') is 0, which would disable the timeout).
    const ms = timeout.trim() === '' ? NaN : Number(timeout);
    if (Number.isInteger(ms) && ms >= 0 && ms <= 3_600_000) void update({ requestTimeoutMs: ms });
    else setTimeoutText(String(settings.requestTimeoutMs));
  };

  const clearHistory = async (): Promise<void> => {
    if (!(await useUi.getState().confirm('Delete the saved responses of every request?', 'Clear')))
      return;
    try {
      await api().history.delete(null);
      useUi.getState().toast('success', 'Response history cleared');
    } catch (err) {
      useUi.getState().toast('error', `Could not clear history: ${errorText(err)}`);
    }
  };

  const checkNow = async (): Promise<void> => {
    try {
      await api().updates.check();
    } catch (err) {
      useUi.getState().toast('error', `Update check failed: ${errorText(err)}`);
    }
  };

  return (
    <Modal title="Settings" onClose={close} testId="settings-modal">
      <div className="form-grid">
        <label htmlFor="setting-timeout">Request timeout (ms)</label>
        <div>
          <input
            id="setting-timeout"
            className="input"
            type="number"
            min={0}
            step={1000}
            value={timeout}
            data-testid="setting-timeout"
            onChange={(e) => {
              setTimeoutText(e.target.value);
            }}
            onBlur={commitTimeout}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTimeout();
            }}
          />
          <p className="hint">0 disables the timeout.</p>
        </div>

        <label htmlFor="setting-autoupdate">Automatic updates</label>
        <div className="row-inline">
          <input
            id="setting-autoupdate"
            type="checkbox"
            checked={settings.autoUpdate}
            data-testid="setting-autoupdate"
            onChange={(e) => void update({ autoUpdate: e.target.checked })}
          />
          <button className="button" data-testid="check-updates" onClick={() => void checkNow()}>
            Check now
          </button>
        </div>

        <label htmlFor="setting-history">Save response history</label>
        <div className="row-inline">
          <input
            id="setting-history"
            type="checkbox"
            checked={settings.saveHistory}
            data-testid="setting-history"
            onChange={(e) => void update({ saveHistory: e.target.checked })}
          />
          <span className="hint">Last 20 responses per request.</span>
          <button
            className="button"
            data-testid="clear-history"
            onClick={() => void clearHistory()}
          >
            Clear all history
          </button>
        </div>

        <label htmlFor="setting-cookies">Send and store cookies</label>
        <div className="row-inline">
          <input
            id="setting-cookies"
            type="checkbox"
            checked={settings.cookiesEnabled}
            data-testid="setting-cookies"
            onChange={(e) => void update({ cookiesEnabled: e.target.checked })}
          />
          <button
            className="button"
            data-testid="manage-cookies"
            onClick={() => {
              useUi.getState().openModal({ kind: 'cookies' });
            }}
          >
            Manage cookies…
          </button>
        </div>

        <label htmlFor="setting-theme">Theme</label>
        <select
          id="setting-theme"
          className="select"
          value={settings.themeId}
          data-testid="setting-theme"
          onChange={(e) => void update({ themeId: e.target.value })}
        >
          {Object.entries(THEMES).map(([id, theme]) => (
            <option key={id} value={id}>
              {theme.name}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}
