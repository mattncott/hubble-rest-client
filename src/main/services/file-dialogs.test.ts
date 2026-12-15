import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileDialogs } from './file-dialogs';

/** What the fake native dialogs answer, and what they were asked. */
interface DialogState {
  focused: object | null;
  saveAnswer: { canceled: boolean; filePath: string | undefined };
  openAnswer: { canceled: boolean; filePaths: string[] };
  calls: unknown[][];
}

const electron = vi.hoisted((): DialogState => ({
  focused: null,
  saveAnswer: { canceled: false, filePath: '' },
  openAnswer: { canceled: false, filePaths: [] },
  calls: [],
}));

vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => electron.focused },
  dialog: {
    showSaveDialog: (...args: unknown[]) => {
      electron.calls.push(args);
      return Promise.resolve(electron.saveAnswer);
    },
    showOpenDialog: (...args: unknown[]) => {
      electron.calls.push(args);
      return Promise.resolve(electron.openAnswer);
    },
  },
}));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hubble-dialogs-'));
  electron.focused = null;
  electron.calls = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('FileDialogs.saveFile', () => {
  it('writes the file where the user chose and returns the path', async () => {
    const target = join(dir, 'out.json');
    electron.saveAnswer = { canceled: false, filePath: target };
    const filters = [{ name: 'JSON', extensions: ['json'] }];

    expect(await new FileDialogs().saveFile({ fileName: 'x.json', content: '{}' }, filters)).toBe(
      target,
    );
    expect(await readFile(target, 'utf8')).toBe('{}');
    expect(electron.calls[0]).toEqual([{ defaultPath: 'x.json', filters }]);
  });

  it('parents the dialog to the focused window', async () => {
    const win = { id: 1 };
    electron.focused = win;
    electron.saveAnswer = { canceled: false, filePath: join(dir, 'b.bin') };
    await new FileDialogs().saveFile({ fileName: 'b.bin', content: new Uint8Array([1, 2]) });
    expect(electron.calls[0]?.[0]).toBe(win);
    expect([...(await readFile(join(dir, 'b.bin')))]).toEqual([1, 2]);
  });

  it('returns null and writes nothing when cancelled', async () => {
    electron.saveAnswer = { canceled: true, filePath: join(dir, 'no.json') };
    expect(await new FileDialogs().saveFile({ fileName: 'no.json', content: 'x' })).toBeNull();
    electron.saveAnswer = { canceled: false, filePath: undefined };
    expect(await new FileDialogs().saveFile({ fileName: 'no.json', content: 'x' })).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('FileDialogs.saveToFolder', () => {
  it('writes every file into the chosen folder', async () => {
    electron.openAnswer = { canceled: false, filePaths: [dir] };
    const result = await new FileDialogs().saveToFolder([
      { fileName: 'a.json', content: 'A' },
      { fileName: 'b.json', content: 'B' },
    ]);
    expect(result).toBe(dir);
    expect((await readdir(dir)).sort()).toEqual(['a.json', 'b.json']);
  });

  it('returns null when cancelled or no folder is picked', async () => {
    electron.focused = { id: 2 };
    electron.openAnswer = { canceled: true, filePaths: [dir] };
    expect(await new FileDialogs().saveToFolder([{ fileName: 'a', content: '' }])).toBeNull();
    electron.openAnswer = { canceled: false, filePaths: [] };
    expect(await new FileDialogs().saveToFolder([{ fileName: 'a', content: '' }])).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });
});

describe('FileDialogs.openFile', () => {
  it('returns the picked file, or null when cancelled', async () => {
    electron.openAnswer = { canceled: false, filePaths: ['/a/b.bin'] };
    expect(await new FileDialogs().openFile()).toBe('/a/b.bin');
    electron.focused = { id: 1 };
    electron.openAnswer = { canceled: true, filePaths: [] };
    expect(await new FileDialogs().openFile()).toBeNull();
    expect(electron.calls[1]?.[0]).toEqual({ id: 1 });
  });
});
