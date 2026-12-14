/**
 * The renderer's only access point to `window.hubble` (the preload bridge).
 * Tests stub `window.hubble` (or mock this module) to fake the main process.
 */
import type { HubbleApi } from '../shared/ipc-contract';

export function api(): HubbleApi {
  return window.hubble;
}

/** Turns an IPC rejection into a readable message (drops Electron's "Error invoking…" prefix). */
export function errorText(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
