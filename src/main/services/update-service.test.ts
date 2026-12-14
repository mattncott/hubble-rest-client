import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeUpdater, RecordingTelemetry } from '../../../test/support/fakes';
import type { UpdateState } from '../../shared/models';
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, UpdateService } from './update-service';

let updater: FakeUpdater;
let telemetry: RecordingTelemetry;

beforeEach(() => {
  updater = new FakeUpdater();
  telemetry = new RecordingTelemetry();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('UpdateService in development (not packaged)', () => {
  it('reports dev and never touches the updater', async () => {
    const service = new UpdateService(updater, false, telemetry);
    service.setAutoUpdate(true);
    await service.check();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(service.getState()).toEqual({ state: 'dev' });
    expect(updater.checks).toBe(0);
    expect(updater.autoDownload).toBe(false);
  });
});

describe('UpdateService when packaged', () => {
  const packaged = () => new UpdateService(updater, true, telemetry);

  it('enables background download and install-on-quit', () => {
    packaged();
    expect(updater.autoDownload).toBe(true);
    expect(updater.autoInstallOnAppQuit).toBe(true);
  });

  it('checks 10 s after launch and then every 4 hours', async () => {
    packaged().setAutoUpdate(true);
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1);
    expect(updater.checks).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(updater.checks).toBe(1);
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(updater.checks).toBe(2);
  });

  it('stops scheduled checks when auto-update is turned off, and resumes when on', async () => {
    const service = packaged();
    service.setAutoUpdate(true);
    service.setAutoUpdate(false);
    expect(service.getState()).toEqual({ state: 'disabled' });
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(updater.checks).toBe(0);

    service.setAutoUpdate(true);
    expect(service.getState()).toEqual({ state: 'idle' });
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS);
    expect(updater.checks).toBe(1);
  });

  it('dispose cancels pending checks', async () => {
    const service = packaged();
    service.setAutoUpdate(true);
    service.dispose();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(updater.checks).toBe(0);
  });

  it('maps updater events to states and notifies listeners until unsubscribed', () => {
    const service = packaged();
    const seen: UpdateState[] = [];
    const unsubscribe = service.onStateChange((s) => seen.push(s));

    updater.emit('checking-for-update');
    updater.emit('update-available', { version: '1.1.0' });
    updater.emit('update-downloaded', { version: '1.1.0' });
    updater.emit('update-not-available');
    updater.emit('error', new Error('404 Not Found'));
    unsubscribe();
    updater.emit('checking-for-update');

    expect(seen).toEqual([
      { state: 'checking' },
      { state: 'available', version: '1.1.0' },
      { state: 'downloaded', version: '1.1.0' },
      { state: 'idle' },
      { state: 'error', message: '404 Not Found' },
    ]);
    expect(service.getState()).toEqual({ state: 'checking' });
  });

  it('turns a failed check into the error state', async () => {
    const service = packaged();
    updater.failWith = new Error('offline');
    await service.check();
    expect(service.getState()).toEqual({ state: 'error', message: 'offline' });

    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a non-Error rejection is the point.
    updater.checkForUpdates = () => Promise.reject('plain string');
    await service.check();
    expect(service.getState()).toEqual({ state: 'error', message: 'plain string' });
  });

  it('installs only once an update is downloaded', () => {
    const service = packaged();
    service.install();
    expect(updater.installs).toBe(0);

    updater.emit('update-downloaded', { version: '2.0.0' });
    service.install();
    expect(updater.installs).toBe(1);
    expect(telemetry.events).toEqual([{ event: 'update_installed' }]);
  });
});
