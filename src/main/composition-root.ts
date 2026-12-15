/**
 * The only place that constructs concrete services (architecture.md §3).
 * Tests pass `overrides` to swap any dependency for a fake.
 */
import { join } from 'node:path';
import { app, shell } from 'electron';
import electronUpdater from 'electron-updater';
import type { AppInfo } from '../shared/ipc-contract';
import { CookieJarService } from './services/cookie-jar';
import { FileDialogs } from './services/file-dialogs';
import { HttpEngine } from './services/http-engine';
import { nodeHttpFetch, type Transport } from './services/http-transport';
import { ImportExportService } from './services/import-export/import-export-service';
import { SafeStorageCipher } from './services/secrets/safe-storage-cipher';
import type { SecretCipher } from './services/secrets/types';
import { JsonFileStorage } from './services/storage/json-file-storage';
import type { StorageProvider } from './services/storage/types';
import { OAuthService } from './services/oauth';
import { NoopTelemetry } from './services/telemetry/noop-telemetry';
import type { TelemetryService } from './services/telemetry/types';
import { UpdateService, type Updater } from './services/update-service';
import { VariableResolver } from './services/variable-resolver';

export interface Services {
  appInfo: AppInfo;
  storage: StorageProvider;
  http: HttpEngine;
  io: ImportExportService;
  updates: UpdateService;
  files: FileDialogs;
  telemetry: TelemetryService;
  cookies: CookieJarService;
  oauth: OAuthService;
}

export interface ComposeOverrides extends Partial<Services> {
  cipher?: SecretCipher;
  fetch?: Transport;
  updater?: Updater;
  isPackaged?: boolean;
}

export function compose(userDataDir: string, overrides: ComposeOverrides = {}): Services {
  const appInfo = overrides.appInfo ?? { version: app.getVersion(), platform: process.platform };
  const telemetry = overrides.telemetry ?? new NoopTelemetry();
  const storage =
    overrides.storage ??
    new JsonFileStorage(join(userDataDir, 'data'), overrides.cipher ?? new SafeStorageCipher());
  const fetch = overrides.fetch ?? nodeHttpFetch;
  const cookies = overrides.cookies ?? new CookieJarService(storage.cookies);
  const oauth = overrides.oauth ?? new OAuthService(fetch, openHttpUrl);
  const http =
    overrides.http ??
    new HttpEngine(new VariableResolver(), storage, telemetry, fetch, cookies, oauth);
  return {
    appInfo,
    storage,
    http,
    io: overrides.io ?? new ImportExportService(storage, appInfo.version, telemetry),
    updates:
      overrides.updates ??
      new UpdateService(
        overrides.updater ?? electronUpdater.autoUpdater,
        overrides.isPackaged ?? app.isPackaged,
        telemetry,
      ),
    files: overrides.files ?? new FileDialogs(),
    telemetry,
    cookies,
    oauth,
  };
}

/** Only http(s) URLs are handed to the OS browser (OAuth login pages). */
export function openHttpUrl(url: string): Promise<void> {
  const { protocol } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') {
    return Promise.reject(new Error(`Refusing to open a ${protocol} URL`));
  }
  // eslint-disable-next-line no-restricted-syntax -- this is the validated http(s)-only helper.
  return shell.openExternal(url);
}
