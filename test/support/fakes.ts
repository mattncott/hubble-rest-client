/** Hand-written fakes of the main-process seams (no mocking library, testing.md §2). */
import type { FileToWrite } from '../../src/main/services/file-dialogs';
import type { CookieHooks } from '../../src/main/services/http-transport';
import type { OAuthService } from '../../src/main/services/oauth';
import type { SecretCipher } from '../../src/main/services/secrets/types';
import type { TelemetryProps, TelemetryService } from '../../src/main/services/telemetry/types';
import type { Updater } from '../../src/main/services/update-service';

const PREFIX = 'fake-cipher:';

/** A cookie jar that never holds anything (HttpEngine tests that are not about cookies). */
export const emptyJar: CookieHooks = {
  get: () => Promise.resolve(''),
  store: () => Promise.resolve(),
};

/** OAuth for HttpEngine tests that never refresh a token. */
export const unusedOAuth: Pick<OAuthService, 'refresh'> = {
  refresh: () => Promise.reject(new Error('unexpected OAuth refresh')),
};

/** Reversible "encryption" whose output never contains the plain text. */
export class FakeCipher implements SecretCipher {
  constructor(public available = true) {}

  isAvailable(): Promise<boolean> {
    return Promise.resolve(this.available);
  }

  encrypt(plain: string): Promise<string> {
    return Promise.resolve(Buffer.from(PREFIX + plain).toString('base64'));
  }

  decrypt(encoded: string): Promise<string> {
    const text = Buffer.from(encoded, 'base64').toString();
    return text.startsWith(PREFIX)
      ? Promise.resolve(text.slice(PREFIX.length))
      : Promise.reject(new Error('FakeCipher: not a ciphertext'));
  }
}

export class RecordingTelemetry implements TelemetryService {
  readonly events: { event: string; props?: TelemetryProps }[] = [];
  enabled = true;

  track(event: string, props?: TelemetryProps): void {
    this.events.push(props ? { event, props } : { event });
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }
}

type UpdaterEvent = Parameters<Updater['on']>[0];

/** Records calls and lets the test fire electron-updater events. */
export class FakeUpdater implements Updater {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  checks = 0;
  installs = 0;
  /** When set, `checkForUpdates` rejects with it. */
  failWith: Error | null = null;
  private readonly handlers = new Map<string, ((arg: unknown) => void)[]>();

  on: Updater['on'] = (event: UpdaterEvent, listener: (...args: never[]) => void) => {
    const list = this.handlers.get(event) ?? [];
    list.push(listener as (arg: unknown) => void);
    this.handlers.set(event, list);
    return this as never;
  };

  emit(event: UpdaterEvent, arg?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(arg);
  }

  checkForUpdates: Updater['checkForUpdates'] = () => {
    this.checks++;
    return this.failWith ? Promise.reject(this.failWith) : Promise.resolve(null);
  };

  quitAndInstall: Updater['quitAndInstall'] = () => {
    this.installs++;
  };
}

/** Stands in for the native save/folder dialogs: records the files instead of writing them. */
export class FakeFileDialogs {
  readonly saved: { file: FileToWrite; filters: unknown[] }[] = [];
  readonly folders: FileToWrite[][] = [];
  /** The path the "user" picks; null simulates Cancel. */
  answer: string | null = '/picked/path';

  saveFile(file: FileToWrite, filters: Electron.FileFilter[] = []): Promise<string | null> {
    if (this.answer !== null) this.saved.push({ file, filters });
    return Promise.resolve(this.answer);
  }

  saveToFolder(files: FileToWrite[]): Promise<string | null> {
    if (this.answer !== null) this.folders.push(files);
    return Promise.resolve(this.answer);
  }

  openFile(): Promise<string | null> {
    return Promise.resolve(this.answer);
  }
}
