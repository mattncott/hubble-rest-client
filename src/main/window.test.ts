import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMainWindow } from './window';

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
