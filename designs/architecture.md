# Architecture

## 1. Process model

```
┌──────────────────────── Main process (Node) ────────────────────────┐
│ composition-root.ts  ← builds every service once, wires IPC          │
│                                                                      │
│  WorkspaceRepository ─┐                                               │
│  EnvironmentRepository├─ StorageProvider (JsonFileStorage in v1)      │
│  SettingsRepository  ─┘                                               │
│  HttpEngine          (node:http/https, timing, cookie-less)           │
│  VariableResolver    ({{var}} substitution)                           │
│  ImportExportService (Hubble + Postman converters)                    │
│  SecretCipher        (Electron safeStorage)                           │
│  UpdateService       (electron-updater → GitHub Releases)             │
│  TelemetryService    (NoopTelemetry in v1)                            │
└──────────────▲───────────────────────────────────────────────────────┘
               │ typed IPC (ipcMain.handle / ipcRenderer.invoke)
┌──────────────┴──────── Preload (contextBridge) ───────────────────────┐
│ exposes window.hubble = { workspace, env, http, io, updates, settings }│
└──────────────▲───────────────────────────────────────────────────────┘
┌──────────────┴──────── Renderer (React) ──────────────────────────────┐
│ Zustand stores · components · themes (CSS variables)                  │
└──────────────────────────────────────────────────────────────────────┘
```

Security settings: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, and a strict CSP. The renderer never touches the filesystem or the network directly.

**Why requests go out from the main process:** a browser renderer runs into CORS, forbidden headers (`Host`, `Cookie`) and preflight requests. Node's `http`/`https` modules have none of these limits, which is how a real REST client has to behave.

## 2. Folder layout

```
src/
  main/
    composition-root.ts
    ipc.ts                  # registers handlers, one per service method
    services/
      storage/
        types.ts            # StorageProvider, repositories (interfaces)
        json-file-storage.ts
      http-engine.ts
      variable-resolver.ts
      import-export/
        hubble.ts
        postman.ts
      secret-cipher.ts
      update-service.ts
      telemetry.ts          # interface + NoopTelemetry
  preload/index.ts
  shared/
    models.ts               # entity types shared by main + renderer
    ipc-contract.ts         # one typed map of channel → (args, result)
  renderer/
    App.tsx
    stores/
    components/
    themes/
      tokens.ts             # token names (the theme contract)
      hubble-dark.json
```

## 3. Dependency injection

Electron has no container built in. We use **constructor injection with a single composition root**, which is the same pattern as .NET `Program.cs` without a framework:

```ts
// composition-root.ts
export function compose(userDataDir: string) {
  const cipher   = new SafeStorageCipher();
  const storage  = new JsonFileStorage(path.join(userDataDir, 'data'), cipher);
  const resolver = new VariableResolver();
  const telemetry: TelemetryService = new NoopTelemetry();
  return {
    workspace: storage.workspace,
    environments: storage.environments,
    settings: storage.settings,
    http: new HttpEngine(resolver, storage.environments, telemetry),
    io: new ImportExportService(storage),
    updates: new UpdateService(telemetry),
  };
}
```

Services depend on **interfaces** (`StorageProvider`, `TelemetryService`) and never on concrete classes. To swap storage (SQLite, a cloud sync service, etc.), write a new `StorageProvider` and change one line in `compose()`. A DI container library like `tsyringe` or `inversify` isn't needed at this size. Add one only if the graph grows past what fits comfortably in `compose()`.

## 4. Storage

```ts
interface StorageProvider {
  workspace: WorkspaceRepository;     // projects, folders, requests
  environments: EnvironmentRepository;
  settings: SettingsRepository;       // active env, theme, window state, open tabs
}

interface WorkspaceRepository {
  listProjects(): Promise<Project[]>;
  getProject(id: string): Promise<Project>;          // full tree
  saveProject(p: Project): Promise<void>;
  deleteProject(id: string): Promise<void>;
}
```

**v1 implementation, `JsonFileStorage`:**
- Location: `%APPDATA%/Hubble Rest Client/data/` (Windows) or `~/.config/Hubble Rest Client/data/` (Linux), via `app.getPath('userData')`.
- One file per project (`projects/<id>.json`), plus `environments.json` and `settings.json`. That keeps writes small and makes the files diff-friendly.
- Atomic writes: write to `*.tmp`, then `rename`, so a crash can't corrupt a file.
- Each file carries a `schemaVersion`. A migration function runs on load when the version is older.
- Secret values are stored as `{ "$enc": "<base64>" }` and decrypted by `SecretCipher` on read.

## 5. HTTP engine

Input: a `RequestDefinition`, the active environment ID and the project ID.
1. Resolve variables (see data-model.md §3) in the URL, query params, headers, body fields and bearer token.
2. Build the body:
   - `json`: send the raw text as-is, with `Content-Type: application/json` if the user hasn't set that header.
   - `form-urlencoded`: send `URLSearchParams` built from the enabled rows.
3. Add `Authorization: Bearer <token>` when auth is set to bearer.
4. Send with the `node:http`/`node:https` transport (`http-transport.ts`) and an `AbortController` (the Cancel button and a timeout from settings). Time it with `performance.now()`. The transport follows redirects like fetch's `redirect: 'follow'` (up to 20 hops; 303, and a POST after 301/302, become GET; credentials are dropped on a cross-origin hop), decodes gzip, deflate and br, and turns network error codes into readable messages that keep the code.

   **Why not Node `fetch`:** undici implements the browser fetch spec, so it refuses the "bad ports" list (1, 6000, 6665–6669, 10080 and more) with just "bad port", and limits some headers. A REST client must reach any port and send any header (`Host` included). The engine still takes a fetch-like function, so unit tests inject a fake.
5. Return a `ResponseResult`: `{ status, statusText, headers[], bodyText, bodyBase64?, sizeBytes, timeMs, error? }`.

Response bodies over 50 MB are truncated for display. ponytail: there's no streaming viewer yet; add one if large downloads become common.

## 6. Versioning (semver)

- `package.json` `version` is the single source of truth. The app reads it with `app.getVersion()`.
- Commits follow **Conventional Commits** (`feat:` bumps minor, `fix:` bumps patch, `feat!:` or `BREAKING CHANGE` bumps major).
- **release-please** (GitHub Action) opens a release PR that bumps the version and writes `CHANGELOG.md`. Merging that PR tags `vX.Y.Z`.
- The tag push triggers the build workflow, which publishes the release.
- Pre-releases use `X.Y.Z-beta.N` and are published to the `beta` update channel.

## 7. Installer and auto-update

| Platform | Target | Auto-update |
|---|---|---|
| Windows x64 | NSIS `.exe` (per-user install, no admin needed) | Yes |
| Linux x64 | AppImage | Yes |
| Linux x64 | `.deb` | No (users update through the package manager) |

- `electron-builder.yml` sets `publish: { provider: github, owner, repo }`.
- A GitHub Actions matrix (`windows-latest`, `ubuntu-latest`) runs `electron-builder --publish always` on tag pushes, using `GH_TOKEN`.
- `UpdateService` calls `autoUpdater.checkForUpdates()` 10 seconds after launch and then every 4 hours. Updates download in the background. A toast offers **Restart to update**, and otherwise the update installs when the app quits.
- A Settings toggle controls automatic checks, and a menu item runs a manual check.
- Signing: not configured for v1. Add `win.certificateFile` (or Azure Trusted Signing) later. No code changes are needed.

## 8. Telemetry seam

```ts
interface TelemetryService {
  track(event: string, props?: Record<string, string | number | boolean>): void;
  setEnabled(enabled: boolean): void;
}
```

v1 ships `NoopTelemetry`. Calls are placed at a few points only: app start, request sent (method and status class, **never the URL or body**), import or export, and update installed. A later version adds a real implementation, an opt-in toggle in Settings and a first-run consent dialog.

## 9. Testing

See [testing.md](testing.md). It covers the four tiers (unit, integration, architecture and static analysis), the CI gates and the per-feature Definition of Done.
