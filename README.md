# Hubble Rest Client

A desktop REST client for Windows and Linux, built with Electron, TypeScript and React.
Requests go out from the main process (no CORS limits), data is stored locally as JSON files,
and secrets are encrypted with the OS keyring.

Design documents live in [`designs/`](designs/README.md).

## Development setup

Requirements: Node 24 and npm 11.

```sh
npm install
npm run dev
```

`npm run dev` starts electron-vite with hot reload for the renderer. Press **F12** in a
development window to open DevTools.

### Use a throwaway data folder

The app stores its data under `%APPDATA%/Hubble Rest Client/data` (Windows) or
`~/.config/Hubble Rest Client/data` (Linux). Set `HUBBLE_USER_DATA_DIR` to point it somewhere
else. Tests, E2E runs and screenshots must always do this:

```sh
# Git Bash / Linux
HUBBLE_USER_DATA_DIR="$(mktemp -d)" npm run dev
```

```powershell
# PowerShell
$env:HUBBLE_USER_DATA_DIR = (New-Item -ItemType Directory -Path "$env:TEMP\hubble-dev" -Force).FullName
npm run dev
```

## Scripts

| Script                             | What it does                                                   |
| ---------------------------------- | -------------------------------------------------------------- |
| `npm run dev`                      | Run the app in development mode                                |
| `npm run build`                    | Build main, preload and renderer into `out/`                   |
| `npm start`                        | Run the built app from `out/`                                  |
| `npm run typecheck`                | Strict TypeScript check (node and web configs)                 |
| `npm run lint`                     | ESLint (`strict-type-checked`, React, Electron security rules) |
| `npm run format` / `format:check`  | Prettier write / check                                         |
| `npm run dist`                     | Build installers for the current platform into `dist/`         |
| `npm run dist:win`                 | Windows NSIS installer                                         |
| `npm run dist:linux`               | Linux AppImage and `.deb`                                      |
| `npm test`, `test:cov`, `test:e2e` | Unit/integration tests, with coverage, and Playwright E2E      |
| `npm run arch`                     | Architecture rules (dependency-cruiser)                        |
| `npm run verify`                   | Everything CI runs except E2E                                  |

## Project layout

```
src/
  shared/    models, IPC contract, zod schemas, pure helpers (URL, variables, tree)
  main/      composition root, IPC registration, window, services (storage, secrets,
             HTTP engine, variable resolver, import/export, updater, telemetry)
  preload/   window.hubble bridge, generated from the IPC contract
  renderer/  React app: stores (zustand), components, themes (CSS variables)
resources/   app icons (icon.svg is the source)
```

- Every service receives its dependencies through its constructor. `compose(userDataDir,
overrides?)` in `src/main/composition-root.ts` is the only place that constructs concrete
  classes.
- Every renderer → main payload is validated with zod in `src/main/ipc.ts`.
- Renderer code reaches the main process only through `src/renderer/api.ts`.
- Components use theme tokens (`var(--token)`) only. Themes are JSON files in
  `src/renderer/themes/`.

## After `git init`

The repository is not under git yet. Once it is:

1. `git init` and add the GitHub remote.
2. Install the local git hooks (ESLint + Prettier on staged files, commitlint on messages):

   ```sh
   npx simple-git-hooks
   ```

3. In `electron-builder.yml`, replace `owner: CHANGE_ME` with the GitHub owner of the
   repository. Until then, packaged builds report _Update check failed_ in the status bar.
4. Protect `main` (Settings → Branches): require a pull request, and require these status
   checks to pass: `static`, `arch`, `test (ubuntu-latest)`, `test (windows-latest)`,
   `e2e (ubuntu-latest)`, `e2e (windows-latest)` and `analyze` (CodeQL). Add one required
   approving review once the team has more than one person.
5. Create the `RELEASE_PLEASE_TOKEN` repository secret (Settings → Secrets and variables →
   Actions). Use a fine-grained personal access token, or a GitHub App token, scoped to this
   repository with **Contents** and **Pull requests** set to read and write. release-please
   opens the release PR with it; a PR opened with the default `GITHUB_TOKEN` never triggers
   CI, so its required checks would never pass.
6. After the first release (v0.1.0) is out, delete the `"release-as": "0.1.0"` line from
   `release-please-config.json`. It pins the first version and would otherwise pin every
   later release too.

## Release flow

Versions follow semver, with `package.json` as the single source of truth.

1. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `fix:` bumps the
   patch version, `feat:` the minor version, and `feat!:` or a `BREAKING CHANGE:` footer the
   major version. Before 1.0.0 a breaking change bumps the minor version instead.
2. On every push to `main`, release-please (`.github/workflows/release.yml`) opens or updates a
   release PR that bumps the version and updates `CHANGELOG.md`.
3. Merging the release PR tags `vX.Y.Z` and creates the GitHub release. The same workflow then
   builds the Windows and Linux installers and publishes them to that release.
4. Installed apps check GitHub Releases 10 seconds after launch and then every 4 hours,
   download updates in the background and offer **Restart to update**. Automatic checks can be
   turned off in Settings.

Builds are not code-signed yet, so Windows SmartScreen warns on first install.
