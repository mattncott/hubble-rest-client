# Phase 1 Build Plan

Phase 1 = the first-pass feature set from the original brief, built to the designs in this folder
([architecture.md](architecture.md), [data-model.md](data-model.md), [ui-design.md](ui-design.md),
[testing.md](testing.md), and [mockup.html](mockup.html) for the look).
Where this plan and a design doc disagree, **this plan wins**. It records the resolutions in §2.

Constraints:
- Work in `C:\Github\hubble-rest` (Windows 11, Node 24, npm 11).
- **No git commands that change state.** No `git init` and no commits. The user will set up the repository later.
- The app must never read or write the developer's real app data during tests or E2E runs (§2.4).

## 1. Scope

### In scope
| Area | Features |
|---|---|
| Requests | GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS, plus custom verbs. URL with `{{var}}` highlighting and autocomplete. Params table synced both ways with the URL query. Headers table. Body: none / JSON (CodeMirror, lint, Beautify) / form-urlencoded / unsupported (read-only notice). Auth: none / bearer (token, prefix, show or hide). Send (Enter or Ctrl+Enter), Cancel, timeout. |
| Response | Status pill (2xx/3xx/4xx/5xx/error), time, size. Preview tab: JSON pretty-printed and foldable, text raw, images inline, binary shows size plus *Save to file*. Headers table. Raw tab. Bodies over 50 MB are truncated. Kept in memory per tab only. |
| Explorer | Projects → nested folders → requests. Create, rename (F2), duplicate and delete via context menu and the **+** menu. Drag and drop to move requests and folders between folders and projects. Filter box. Preview tab on single click, pinned tab on double click. ARIA tree keyboard navigation. |
| Environments | Global environments (create, rename, delete, colour), env picker at the top of the explorer, and Ctrl+E. A project variables editor. Secret toggle that masks values. Resolution order: project, then active env, then unresolved (red). Hover shows the resolved value and its scope. |
| Import/Export | Import Hubble, Postman collection v2.0/v2.1 and Postman environment files (auto-detected), with a summary and warnings dialog. Export everything or one project to `.hubble.json` (secrets excluded unless a box is ticked). Export to Postman: one collection per project plus one environment file per environment, into a chosen folder. |
| Shell | Three-pane layout with splitters that persist, stacking vertically below 1100px. Tab strip with dirty and preview states. Status bar showing version and update state. Toasts. Quick search (Ctrl+P) across requests. Every shortcut in ui-design.md §3 except the cURL item. A Settings modal: request timeout, auto-update toggle, theme picker (one theme). |
| Platform | Secure window (contextIsolation, sandbox, no nodeIntegration, strict CSP). Typed IPC with zod validation of every renderer → main payload. JSON file storage with atomic writes, `schemaVersion` and a migration hook. Secrets encrypted via `safeStorage`. Updater wired to GitHub Releases. Telemetry no-op. |
| Theming | Token contract plus `hubble-dark.json`, applied as CSS variables. No raw hex values in components. Inter and JetBrains Mono bundled through `@fontsource/*`. |
| Delivery | `electron-builder` config for NSIS (Windows), AppImage and deb (Linux). release-please config, a release workflow, CI workflow, CodeQL workflow, Dependabot, PR template and commitlint. |

### Out of scope for phase 1
- *Send and copy as cURL* (marked v1.1 in the design).
- Reordering key-value rows by drag and drop. Tree drag and drop *is* in scope.
- Response history, cookies, other auth types and body types, and scripts.
- Code signing, macOS builds and a real telemetry backend.

## 2. Resolutions to the design docs

1. **File naming:** interfaces live in `types.ts` files. Each concrete implementation gets its own file, so the architecture rule "only `composition-root.ts` imports concretes" can be checked:
   - `services/storage/types.ts`, `json-file-storage.ts`
   - `services/secrets/types.ts` (`SecretCipher`), `safe-storage-cipher.ts`
   - `services/telemetry/types.ts` (`TelemetryService`), `noop-telemetry.ts`
   - The remaining services (`http-engine.ts`, `variable-resolver.ts`, `import-export/*`, `update-service.ts`) are single concrete classes with no interface. YAGNI: add an interface only when a second implementation appears. Other services may import them as types only, and `compose()` constructs them.
2. **Linux without a keyring:** if `safeStorage.isEncryptionAvailable()` is false, store secrets as `{ "$plain": "..." }`, show a single warning toast, and set `settings.secretsEncrypted = false`. The app must not crash.
3. **Updater in development:** when `!app.isPackaged`, `UpdateService` does nothing and reports the `dev` state in the status bar.
4. **Isolating test data:** if the env var `HUBBLE_USER_DATA_DIR` is set, the main process calls `app.setPath('userData', it)` before anything else. Integration, E2E and screenshot runs always set it to a temp dir.
5. **Git hooks:** no `prepare` script that needs `.git`. Add the `simple-git-hooks` and `lint-staged` config and document `npx simple-git-hooks` in README.md as a step to run after `git init`.
6. **Publish target:** `electron-builder.yml` uses `provider: github` with `owner: CHANGE_ME` and `repo: hubble-rest-client`, marked with a `# TODO(user)` comment.
7. **Coverage exclusions:** entry glue (`src/main/index.ts`, `src/preload/index.ts`, `src/renderer/main.tsx`) is excluded from the per-file gate. E2E covers it instead. No other exclusions without a comment explaining why.
8. **Branching** (approved): short-lived feature branches merge into `main` through PRs gated by CI. Releases are tags created by release-please. `release/x.y` branches are created only to patch an old version. Unfinished features sit behind settings flags. This plan doesn't need any flags.
9. **Versioning:** start at `0.1.0`. `package.json` `productName` is `Hubble Rest Client`, and `appId` is `com.hubble.restclient`.

## 3. Stack (latest stable versions at install time)

electron, electron-vite, vite, typescript, react, react-dom, zustand, zod, codemirror 6
(`@codemirror/*`, `@uiw/react-codemirror` allowed), `@fontsource/inter`, `@fontsource/jetbrains-mono`,
electron-builder, electron-updater, eslint + typescript-eslint + eslint-plugin-react(-hooks), prettier.

Test stack (owned by the testing agent): vitest, `@vitest/coverage-v8`, jsdom,
`@testing-library/react` + `user-event`, `@playwright/test`, dependency-cruiser, commitlint.

Don't add other runtime dependencies without a one-line reason in the final report.

## 4. Target structure

```
package.json  electron.vite.config.ts  electron-builder.yml  tsconfig*.json
eslint.config.js  .prettierrc  commitlint.config.js  release-please-config.json  .release-please-manifest.json
.github/workflows/{ci.yml,codeql.yml,release.yml}  .github/dependabot.yml  .github/pull_request_template.md
README.md  CHANGELOG.md
resources/            # icon.png (>= 256x256, .ico generated at build) / icon.svg
src/
  shared/  models.ts  ipc-contract.ts  schemas.ts (zod)  constants.ts
  main/    index.ts  composition-root.ts  ipc.ts  window.ts
           services/{storage,secrets,telemetry,import-export}/…  http-engine.ts  variable-resolver.ts  update-service.ts
  preload/ index.ts
  renderer/ index.html  main.tsx  App.tsx
           themes/{tokens.ts,hubble-dark.json,apply-theme.ts}
           stores/  components/  hooks/  styles/
test/  support/  fixtures/  integration/          (testing agent)
e2e/                                               (testing agent)
.dependency-cruiser.cjs  vitest.config.ts  playwright.config.ts   (testing agent)
```

Make the code testable for the testing agent:
- Every service takes its dependencies through its constructor.
- `compose()` accepts overrides, as `compose(userDataDir, overrides?)`.
- `registerIpc(ipcMain, services)` is a pure function.
- Renderer components get `window.hubble` through a single `api.ts` module so tests can stub it.
- Interactive elements carry stable `data-testid` attributes for E2E.

## 5. Build order (implementation agent)

1. **Scaffold:** electron-vite with React and TS, strict tsconfig (testing.md §5 flags), ESLint, Prettier and npm scripts (`dev`, `build`, `typecheck`, `lint`, `format`, `format:check`, `dist`, `dist:win`, `dist:linux`). Leave the test scripts as placeholders for the testing agent to fill in.
2. **Shared:** models (data-model.md §1 plus the `secretsEncrypted` setting), the IPC contract map and zod schemas.
3. **Main services:** storage (atomic writes, per-project files, migration hook, secrets), secrets, variable resolver, HTTP engine, import/export (Hubble and Postman both ways), updater, no-op telemetry, `compose()`, IPC registration and the secure window.
4. **Preload bridge:** a `window.hubble` typed from `ipc-contract.ts`.
5. **Renderer:** theme application, shell layout and splitters, explorer (tree, env picker, filter, context menus, drag and drop), tabs, URL bar, request sub-tabs, key-value table, body and auth editors, response pane, environment manager, project variables, import and export dialogs, toasts, status bar, quick search, shortcuts and settings. Match `mockup.html` visually.
6. **Delivery:** electron-builder config, icons, release-please, workflows (`release.yml` only; `ci.yml` and `codeql.yml` belong to the testing agent), Dependabot, PR template, commitlint config and README (dev setup, scripts, release flow, post-`git init` steps).
7. **Self-check:** `npm run typecheck && npm run lint && npm run format:check && npm run build` all pass. `npm run dist:win` produces an NSIS installer in `dist/`.

## 6. Test work (testing agent)

Everything in [testing.md](testing.md):
- vitest config (node env for main and shared, jsdom for the renderer) with per-file coverage thresholds (§2.7).
- Co-located unit tests.
- `test/support/in-memory-storage.ts`, a local HTTP test server helper, and the storage contract suite.
- Integration suites, Postman fixtures (v2.0, v2.1 and environment files) and IPC contract tests.
- `.dependency-cruiser.cjs` with every rule in §4.
- Playwright E2E flows from §3, run against the built app with `HUBBLE_USER_DATA_DIR` set to a temp dir.
- `ci.yml` and `codeql.yml`.
- Filling in the scripts: `arch`, `test`, `test:cov`, `test:e2e`, `verify`.

The testing agent **does not change `src/`** except to add `data-testid` attributes. It lists any source bug it finds (file:line, failing test, expected vs actual) in its report, and leaves the failing test in place, marked `it.fails` or `test.fixme` with a reference to the bug.

## 7. Phase 1 done when

- `npm run verify` and `npm run test:e2e` pass on Windows.
- `npm run dist:win` builds an installer.
- The senior review agent approves.
- Screenshots of each feature area have been captured from the running app.
