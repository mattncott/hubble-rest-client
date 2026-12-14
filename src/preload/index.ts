import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, UPDATE_STATE_EVENT, type HubbleApi } from '../shared/ipc-contract';
import type { UpdateState } from '../shared/models';

/** Builds `window.hubble.<namespace>.<method>` from the contract's channel list. */
function buildApi(): HubbleApi {
  const api: Record<string, Record<string, unknown>> = {
    events: {
      onUpdateState(listener: (state: UpdateState) => void): () => void {
        const wrapped = (_event: Electron.IpcRendererEvent, state: UpdateState): void => {
          listener(state);
        };
        ipcRenderer.on(UPDATE_STATE_EVENT, wrapped);
        return () => ipcRenderer.removeListener(UPDATE_STATE_EVENT, wrapped);
      },
    },
  };
  for (const channel of CHANNELS) {
    const [namespace = '', method = ''] = channel.split(':');
    (api[namespace] ??= {})[method] = (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
  }
  return api as unknown as HubbleApi;
}

contextBridge.exposeInMainWorld('hubble', buildApi());
