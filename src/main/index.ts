import { resolve } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, session } from 'electron';
import { USER_DATA_DIR_ENV } from '../shared/constants';
import { UPDATE_STATE_EVENT } from '../shared/ipc-contract';
import { compose } from './composition-root';
import { registerIpc } from './ipc';
import { createMainWindow } from './window';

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

  const win = createMainWindow(!app.isPackaged);
  const unsubscribe = services.updates.onStateChange((state) => {
    win.webContents.send(UPDATE_STATE_EVENT, state);
  });
  win.on('closed', () => {
    unsubscribe();
    services.updates.dispose();
  });
}
