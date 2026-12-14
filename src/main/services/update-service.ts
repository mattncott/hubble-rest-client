import type { AppUpdater } from 'electron-updater';
import type { UpdateState } from '../../shared/models';
import type { TelemetryService } from './telemetry/types';

/** The slice of electron-updater's `autoUpdater` this service uses (easy to fake in tests). */
export type Updater = Pick<AppUpdater, 'checkForUpdates' | 'quitAndInstall' | 'on'> & {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
};

export const FIRST_CHECK_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * Auto-update via GitHub Releases (architecture.md §7). Does nothing in development
 * (`isPackaged` false) and reports the `dev` state instead.
 */
export class UpdateService {
  private state: UpdateState;
  private readonly listeners = new Set<(state: UpdateState) => void>();
  private timers: ReturnType<typeof setTimeout>[] = [];

  constructor(
    private readonly updater: Updater,
    private readonly isPackaged: boolean,
    private readonly telemetry: TelemetryService,
  ) {
    this.state = isPackaged ? { state: 'idle' } : { state: 'dev' };
    if (!isPackaged) return;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.on('checking-for-update', () => {
      this.setState({ state: 'checking' });
    });
    updater.on('update-available', (info) => {
      this.setState({ state: 'available', version: info.version });
    });
    updater.on('update-not-available', () => {
      this.setState({ state: 'idle' });
    });
    updater.on('update-downloaded', (info) => {
      this.setState({ state: 'downloaded', version: info.version });
    });
    updater.on('error', (err) => {
      this.setState({ state: 'error', message: err.message });
    });
  }

  getState(): UpdateState {
    return this.state;
  }

  onStateChange(listener: (state: UpdateState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts or stops the scheduled checks (10 s after launch, then every 4 h). */
  setAutoUpdate(enabled: boolean): void {
    if (!this.isPackaged) return;
    this.timers.forEach(clearTimeout);
    this.timers = [];
    if (!enabled) {
      this.setState({ state: 'disabled' });
      return;
    }
    if (this.state.state === 'disabled') this.setState({ state: 'idle' });
    this.timers.push(
      setTimeout(() => void this.check(), FIRST_CHECK_DELAY_MS),
      setInterval(() => void this.check(), CHECK_INTERVAL_MS),
    );
  }

  /** Manual or scheduled check. Errors surface through the `error` state. */
  async check(): Promise<void> {
    if (!this.isPackaged) return;
    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      this.setState({ state: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }

  install(): void {
    if (this.state.state !== 'downloaded') return;
    this.telemetry.track('update_installed');
    this.updater.quitAndInstall();
  }

  dispose(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  private setState(state: UpdateState): void {
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }
}
