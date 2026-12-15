import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { createMainWindow, currentBounds, restoreBounds } from './window';

type Handler = (...args: unknown[]) => unknown;

/** Records what createMainWindow does to the window instead of opening one. */
const fake = vi.hoisted(() => {
  class FakeWebContents {
    handlers = new Map<string, (...args: unknown[]) => unknown>();
    windowOpenHandler: (() => unknown) | null = null;
    devToolsToggles = 0;
    on(event: string, handler: (...args: unknown[]) => unknown) {
      this.handlers.set(event, handler);
    }
    setWindowOpenHandler(handler: () => unknown) {
      this.windowOpenHandler = handler;
    }
    toggleDevTools() {
      this.devToolsToggles++;
    }
  }
  class FakeWindow {
    static last: FakeWindow | null = null;
    webContents = new FakeWebContents();
    onceHandlers = new Map<string, () => void>();
    shown = false;
    maximized = false;
    loadedUrl: string | null = null;
    loadedFile: string | null = null;
    constructor(public options: Record<string, unknown>) {
      FakeWindow.last = this;
    }
    once(event: string, handler: () => void) {
      this.onceHandlers.set(event, handler);
    }
    show() {
      this.shown = true;
    }
    maximize() {
      this.maximized = true;
    }
    isMaximized() {
      return this.maximized;
    }
    getNormalBounds() {
      return { x: 10, y: 20, width: 1000, height: 700 };
    }
    loadURL(url: string) {
      this.loadedUrl = url;
      return Promise.resolve();
    }
    loadFile(file: string) {
      this.loadedFile = file;
      return Promise.resolve();
    }
  }
  return { FakeWindow };
});

vi.mock('electron', () => ({ BrowserWindow: fake.FakeWindow }));

const lastWindow = () => {
  const win = fake.FakeWindow.last;
  if (!win) throw new Error('no window created');
  return win;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createMainWindow', () => {
  it('uses the hardened web preferences', () => {
    createMainWindow(false);
    expect(lastWindow().options.webPreferences).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    });
  });

  it('uses the app icon file for the window', () => {
    createMainWindow(false);
    expect(String(lastWindow().options.icon)).toMatch(/icon\.png/);
  });

  it('shows the window once it is ready', () => {
    createMainWindow(false);
    const win = lastWindow();
    expect(win.shown).toBe(false);
    win.onceHandlers.get('ready-to-show')?.();
    expect(win.shown).toBe(true);
  });

  it('blocks navigation and new windows', () => {
    createMainWindow(false);
    const { webContents } = lastWindow();
    const event = { preventDefault: vi.fn() };
    (webContents.handlers.get('will-navigate') as Handler)(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(webContents.windowOpenHandler?.()).toEqual({ action: 'deny' });
  });

  it('loads the bundled page in production, with no DevTools shortcut', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    createMainWindow(false);
    const win = lastWindow();
    expect(win.loadedUrl).toBeNull();
    expect(win.loadedFile?.replaceAll('\\', '/')).toMatch(/renderer\/index\.html$/);
    expect(win.webContents.handlers.has('before-input-event')).toBe(false);
  });

  it('loads the dev server in development and toggles DevTools on F12 only', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
    createMainWindow(true);
    const win = lastWindow();
    expect(win.loadedUrl).toBe('http://localhost:5173');

    const onInput = win.webContents.handlers.get('before-input-event') as Handler;
    onInput({}, { type: 'keyDown', key: 'F12' });
    onInput({}, { type: 'keyUp', key: 'F12' });
    onInput({}, { type: 'keyDown', key: 'F5' });
    expect(win.webContents.devToolsToggles).toBe(1);
  });

  it('falls back to the bundled page in development without a dev server', () => {
    vi.stubEnv('ELECTRON_RENDERER_URL', undefined);
    createMainWindow(true);
    expect(lastWindow().loadedFile).not.toBeNull();
  });
});

describe('window bounds', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1040 };
  const second = { x: 1920, y: 0, width: 1280, height: 1000 };
  const saved = (x: number, y: number, width = 1200, height = 800, maximized = false) => ({
    x,
    y,
    width,
    height,
    maximized,
  });

  it('opens at the default size when nothing was saved', () => {
    expect(restoreBounds(null, [screen])).toEqual({ width: 1440, height: 900 });
  });

  it('restores a position whose title bar is on a current display, including a second one', () => {
    expect(restoreBounds(saved(100, 50), [screen])).toEqual({
      x: 100,
      y: 50,
      width: 1200,
      height: 800,
    });
    expect(restoreBounds(saved(2000, 100), [screen, second])).toMatchObject({ x: 2000, y: 100 });
  });

  it.each([
    ['on a display that is gone', saved(2000, 100)],
    ['above the top edge', saved(100, -30)],
    ['with only a sliver showing', saved(1900, 100)],
    ['below the bottom edge', saved(100, 1030)],
  ])('drops a position %s and keeps the size', (_label, bounds) => {
    expect(restoreBounds(bounds, [screen])).toEqual({ width: 1200, height: 800 });
  });

  describe('multi-monitor layouts with negative coordinates', () => {
    const left = { x: -1920, y: 0, width: 1920, height: 1040 }; // Left of the primary.
    const above = { x: 0, y: -1080, width: 1920, height: 1040 }; // Above the primary.

    it.each([
      ['on a monitor to the left', saved(-1500, 100), [screen, left]],
      ['on a monitor above', saved(200, -1000), [screen, above]],
      ['hanging off the left edge with 100 px of title bar showing', saved(-1100, 0), [screen]],
      ['straddling two monitors', saved(-600, 50), [screen, left]],
    ])('restores a window %s', (_label, bounds, areas) => {
      expect(restoreBounds(bounds, areas)).toMatchObject({ x: bounds.x, y: bounds.y });
    });

    it.each([
      ['whose left monitor was unplugged', saved(-1500, 100), [screen]],
      ['whose top monitor was unplugged', saved(200, -1000), [screen]],
      ['with 99 px of title bar showing', saved(-1101, 0), [screen]],
      ['with the title bar in the gap between offset monitors', saved(100, 1045), [screen]],
    ])('centres a window %s', (_label, bounds, areas) => {
      expect(restoreBounds(bounds, areas)).toEqual({ width: 1200, height: 800 });
    });

    it('centres the window when no display is reported', () => {
      expect(restoreBounds(saved(100, 50), [])).toEqual({ width: 1200, height: 800 });
    });
  });

  it('never restores below the minimum size', () => {
    expect(restoreBounds(saved(0, 0, 100, 50), [screen])).toEqual({
      x: 0,
      y: 0,
      width: 800,
      height: 560,
    });
  });

  it('opens with the saved bounds and maximizes when it was maximized', () => {
    createMainWindow(false, saved(100, 50, 1200, 800, true), [screen]);
    const win = lastWindow();
    expect(win.options).toMatchObject({ x: 100, y: 50, width: 1200, height: 800 });
    expect(win.maximized).toBe(false); // Not before the page is ready to show.
    win.onceHandlers.get('ready-to-show')?.();
    expect(win.maximized).toBe(true);
    expect(win.shown).toBe(true);
    createMainWindow(false, saved(100, 50), [screen]);
    lastWindow().onceHandlers.get('ready-to-show')?.();
    expect(lastWindow().maximized).toBe(false);
  });

  it('saves the normal bounds and whether the window is maximized', () => {
    createMainWindow(false);
    const win = lastWindow();
    win.maximize();
    expect(currentBounds(win as unknown as BrowserWindow)).toEqual({
      x: 10,
      y: 20,
      width: 1000,
      height: 700,
      maximized: true,
    });
  });
});
