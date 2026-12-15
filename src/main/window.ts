import { join } from 'node:path';
import { BrowserWindow, type Rectangle } from 'electron';
import icon from '../../resources/icon.png?asset';
import type { WindowBounds } from '../shared/models';

/** Window chrome colours, matching `bg-app` / `text-muted` in hubble-dark.json. */
const CHROME_BG = '#0E1018';
const CHROME_SYMBOLS = '#9AA1B9';
const TITLE_BAR_HEIGHT = 40;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 560;
/** How much of the title bar must be on a display for a saved position to be used again. */
const MIN_VISIBLE = 100;

/**
 * The size and position to open the window with. The saved size is kept (at least the minimum);
 * the saved position only if the title bar lands on one of the current displays' work areas, so a
 * window saved on a monitor that is gone opens centred instead of off screen.
 */
export function restoreBounds(
  saved: WindowBounds | null,
  workAreas: Rectangle[],
): { x?: number; y?: number; width: number; height: number } {
  if (!saved) return { width: 1440, height: 900 };
  const width = Math.max(MIN_WIDTH, saved.width);
  const height = Math.max(MIN_HEIGHT, saved.height);
  const onScreen = workAreas.some(
    (a) =>
      saved.y >= a.y &&
      saved.y + TITLE_BAR_HEIGHT <= a.y + a.height &&
      Math.min(saved.x + width, a.x + a.width) - Math.max(saved.x, a.x) >= MIN_VISIBLE,
  );
  return onScreen ? { x: saved.x, y: saved.y, width, height } : { width, height };
}

/** What to save on close: the normal (restored) bounds, even while maximized. */
export function currentBounds(win: BrowserWindow): WindowBounds {
  return { ...win.getNormalBounds(), maximized: win.isMaximized() };
}

/** Creates the main window with the hardened web preferences (architecture.md §1). */
export function createMainWindow(
  isDev: boolean,
  saved: WindowBounds | null = null,
  workAreas: Rectangle[] = [],
): BrowserWindow {
  const win = new BrowserWindow({
    ...restoreBounds(saved, workAreas),
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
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
    // Here, not before: maximize() would show the window before its page is ready.
    if (saved?.maximized) win.maximize();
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
