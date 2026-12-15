import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserWindow, dialog } from 'electron';

export interface FileToWrite {
  fileName: string;
  content: string | Uint8Array;
}

/** Native save/folder dialogs plus the file writes that follow them. */
export class FileDialogs {
  /** Asks where to save and writes the file. Returns the path, or null if cancelled. */
  async saveFile(file: FileToWrite, filters: Electron.FileFilter[] = []): Promise<string | null> {
    const options: Electron.SaveDialogOptions = { defaultPath: file.fileName, filters };
    const window = BrowserWindow.getFocusedWindow();
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, file.content);
    return result.filePath;
  }

  /** Asks for one file to read later (request bodies). Returns its path, or null if cancelled. */
  async openFile(): Promise<string | null> {
    const options: Electron.OpenDialogOptions = { title: 'Choose file', properties: ['openFile'] };
    const window = BrowserWindow.getFocusedWindow();
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }

  /** Asks for a folder and writes every file into it. Returns the folder, or null if cancelled. */
  async saveToFolder(files: FileToWrite[]): Promise<string | null> {
    const options: Electron.OpenDialogOptions = {
      title: 'Choose export folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    const window = BrowserWindow.getFocusedWindow();
    const result = window
      ? await dialog.showOpenDialog(window, options)
      : await dialog.showOpenDialog(options);
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return null;
    for (const file of files) await writeFile(join(folder, file.fileName), file.content);
    return folder;
  }
}
