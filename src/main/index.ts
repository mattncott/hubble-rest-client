import { resolve } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, screen, session } from 'electron';
import { USER_DATA_DIR_ENV } from '../shared/constants';
import { UPDATE_STATE_EVENT } from '../shared/ipc-contract';
import { compose } from './composition-root';
import { registerIpc } from './ipc';
import { createMainWindow, currentBounds } from './window';

/** The window-bounds save started on close; quitting waits for it. */
let savingBounds: Promise<unknown> = Promise.resolve();
const SAVE_WAIT_MS = 2000;

// Must run before anything reads userData (phase-1-plan §2.4).
const userDataOverride = process.env[USER_DATA_DIR_ENV];
if (userDataOverride) app.setPath('userData', resolve(userDataOverride));

app.setAppUserModelId('com.hubble.restclient');
// No app menu: its default accelerators (Ctrl+W, Ctrl+R) clash with the app's shortcuts.
Menu.setApplicationMenu(null);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });
  app.on('window-all-closed', () => {
    app.quit();
  });
  // Every way out (closing the window, app.quit(), quitAndInstall) waits for the bounds save,
  // at most SAVE_WAIT_MS so a save that never settles cannot keep the app alive.
  let saved = false;
  app.on('will-quit', (event) => {
    if (saved) return;
    event.preventDefault();
    const timeout = new Promise((resolve) => setTimeout(resolve, SAVE_WAIT_MS));
    void Promise.race([savingBounds, timeout]).finally(() => {
      // In a new task: with the save already done this runs while Electron is still inside the
      // cancelled quit, where another app.quit() is ignored and the app would never exit.
      setImmediate(() => {
        saved = true;
        app.quit();
      });
    });
  });
  app.whenReady().then(start, (err: unknown) => {
    console.error('Failed to start', err);
    app.exit(1);
  });
}

async function start(): Promise<void> {
  // Deny every permission except writing to the clipboard (Copy buttons).
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });

  const services = compose(app.getPath('userData'));
  registerIpc(ipcMain, services);
  const settings = await services.storage.settings.getSettings();
  services.updates.setAutoUpdate(settings.autoUpdate);
  services.telemetry.track('app_start');

  const win = createMainWindow(
    !app.isPackaged,
    settings.windowBounds,
    screen.getAllDisplays().map((d) => d.workArea),
  );
  // 'close' runs again if the page holds the close to flush its saves; the last one wins.
  win.on('close', () => {
    savingBounds = services.storage.settings
      .updateSettings({ windowBounds: currentBounds(win) })
      .catch((err: unknown) => {
        console.error('Could not save the window bounds:', err);
      });
  });
  const unsubscribe = services.updates.onStateChange((state) => {
    win.webContents.send(UPDATE_STATE_EVENT, state);
  });
  win.on('closed', () => {
    unsubscribe();
    services.updates.dispose();
  });
}
