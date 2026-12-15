import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import icon from '../../resources/icon.png?asset';

/** Window chrome colours, matching `bg-app` / `text-muted` in hubble-dark.json. */
const CHROME_BG = '#0E1018';
const CHROME_SYMBOLS = '#9AA1B9';
const TITLE_BAR_HEIGHT = 40;

/** Creates the main window with the hardened web preferences (architecture.md §1). */
export function createMainWindow(isDev: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 560,
    show: false,
    title: 'Hubble Rest Client',
    icon, // Same file the installers use, so the taskbar and title bar match in dev and on Linux.
    backgroundColor: CHROME_BG,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: CHROME_BG, symbolColor: CHROME_SYMBOLS, height: TITLE_BAR_HEIGHT },
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  // The app is a single page: no navigation, no new windows.
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  if (isDev) {
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
  }

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (isDev && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  return win;
}
