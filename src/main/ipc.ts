import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { CHANNELS, type Channel, type IpcArgs, type IpcResult } from '../shared/ipc-contract';
import { ipcArgSchemas } from '../shared/schemas';
import type { Services } from './composition-root';

export type IpcHandlers = {
  [C in Channel]: (...args: IpcArgs<C>) => Promise<IpcResult<C>> | IpcResult<C>;
};

/** One handler per contract channel. Arguments arrive here already validated. */
export function createHandlers(s: Services): IpcHandlers {
  return {
    'app:info': () => s.appInfo,

    'workspace:list': () => s.storage.workspace.listProjects(),
    'workspace:save': async (project) => {
      await s.storage.workspace.saveProject(project);
      return undefined;
    },
    'workspace:delete': async (id) => {
      await s.storage.workspace.deleteProject(id);
      return undefined;
    },

    'env:list': () => s.storage.environments.listEnvironments(),
    'env:save': async (env) => {
      await s.storage.environments.saveEnvironment(env);
      return undefined;
    },
    'env:delete': async (id) => {
      await s.storage.environments.deleteEnvironment(id);
      return undefined;
    },

    'settings:get': () => s.storage.settings.getSettings(),
    'settings:update': async (patch) => {
      const settings = await s.storage.settings.updateSettings(patch);
      if (patch.autoUpdate !== undefined) s.updates.setAutoUpdate(patch.autoUpdate);
      return settings;
    },

    'http:send': (args) => s.http.send(args),
    'http:cancel': (sendId) => {
      s.http.cancel(sendId);
      return undefined;
    },
    'http:saveBody': ({ base64, fileName }) =>
      s.files.saveFile({ fileName, content: Buffer.from(base64, 'base64') }),

    'http:curl': (args) => s.http.curl(args),

    'files:pick': async () => {
      const path = await s.files.openFile();
      if (path !== null) await s.http.allowFile(path);
      return path;
    },

    'vars:test': ({ projectId, variable }) => s.http.testVariable(projectId, variable),

    'oauth:getToken': async (args) => {
      const { auth } = (await s.http.resolve(args)).request;
      if (auth.type !== 'oauth2') throw new Error('The request does not use OAuth 2.0');
      return s.oauth.getToken(auth, args.request.id);
    },
    'oauth:cancel': (requestId) => {
      s.oauth.cancel(requestId);
      return undefined;
    },

    'history:list': async (requestId) => {
      await s.http.historyWritten(); // Include the response of a send that just finished.
      return s.storage.history.listHistory(requestId);
    },
    'history:get': (requestId, entryId) => s.storage.history.getHistoryEntry(requestId, entryId),
    'history:delete': async (requestIds) => {
      await s.storage.history.deleteHistory(requestIds);
      return undefined;
    },

    'cookies:list': () => s.cookies.list(),
    'cookies:delete': async ({ domain, path, name }) => {
      await s.cookies.delete(domain, path, name);
      return undefined;
    },
    'cookies:clear': async () => {
      await s.cookies.clear();
      return undefined;
    },

    'io:inspect': (text) => s.io.inspect(text),
    'io:import': ({ text, onConflict }) => s.io.import(text, onConflict),
    'io:exportHubble': async ({ projectId, includeSecrets }) =>
      s.files.saveFile(await s.io.exportHubble(projectId, includeSecrets), [
        { name: 'Hubble export', extensions: ['json'] },
      ]),
    'io:exportPostman': async ({ includeSecrets }) => {
      const { files, warnings } = await s.io.exportPostman(includeSecrets);
      const folder = await s.files.saveToFolder(files);
      return folder === null ? null : { folder, warnings };
    },

    'updates:getState': () => s.updates.getState(),
    'updates:check': async () => {
      await s.updates.check();
      return undefined;
    },
    'updates:install': () => {
      s.updates.install();
      return undefined;
    },
  };
}

/**
 * Registers every channel on `ipcMain`. Each payload is validated with its zod schema
 * before it reaches a service; calls from untrusted frames are rejected.
 */
export function registerIpc(
  ipcMain: Pick<IpcMain, 'handle'>,
  services: Services,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean = isAppFrame,
): void {
  const handlers = createHandlers(services);
  for (const channel of CHANNELS) {
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      if (!isTrustedSender(event))
        throw new Error(`Blocked IPC call from untrusted sender: ${channel}`);
      const parsed = ipcArgSchemas[channel].safeParse(args);
      if (!parsed.success) {
        throw new Error(
          `Invalid arguments for ${channel}: ${parsed.error.issues[0]?.message ?? ''}`,
        );
      }
      const handler = handlers[channel] as (...a: unknown[]) => unknown;
      return handler(...(parsed.data as unknown[]));
    });
  }
}

/** Only our own bundled page (or the dev server in development) may call IPC. */
function isAppFrame(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? '';
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  return url.startsWith('file://') || (devUrl !== undefined && url.startsWith(devUrl));
}
