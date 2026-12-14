# Hubble Rest Client — Design Documents

| Doc | Covers |
|-----|--------|
| [architecture.md](architecture.md) | Process model, dependency injection, storage, HTTP engine, installer, auto-update, versioning, telemetry seam |
| [data-model.md](data-model.md) | Entities, variable resolution, Hubble file format, Postman import/export mapping |
| [phase-1-plan.md](phase-1-plan.md) | Phase 1 scope, design resolutions, build order, agent split, done criteria |
| [testing.md](testing.md) | Unit, integration, architecture and static-analysis test strategy, CI gates, Definition of Done |
| [ui-design.md](ui-design.md) | Layout, components, interactions, keyboard shortcuts, theming system |
| [mockup.html](mockup.html) | Static visual mockup of the main window (open in a browser) |

## Validation of the original prompt

The request is feasible with Electron. Items checked:

| Requirement | Verdict | Notes |
|---|---|---|
| Electron desktop app, Insomnia-like look | OK | Same layout idea (sidebar / request / response panes) with Hubble's own branding. No Insomnia or Kong assets. |
| Local-only storage, swappable later | OK | Repository interfaces + composition root (Electron has no built-in DI; see architecture.md §3). |
| Semver | OK | `package.json` version is the single source; git tags `vX.Y.Z` drive releases. |
| Installer + auto-update | OK | electron-builder + electron-updater. **Windows** (NSIS) and **Linux** (AppImage). macOS left out because auto-update there needs a paid signing certificate. |
| Future telemetry | OK | A `TelemetryService` interface with a no-op implementation. Nothing is collected in v1. |
| All HTTP methods, URL, headers, body, bearer auth | OK | Sent from the main process with Node's `fetch` (undici), so there are no CORS limits. |
| Body types `application/json`, `application/x-www-form-urlencoded` | OK | Other body types in a Postman import are kept in the file but shown as "unsupported". |
| Response status, time, body, headers | OK | |
| Environments with variables, interchangeable | OK | Global environments, plus optional project-level variables (decision below). |
| Projects shown as folders in the explorer | OK | Projects can contain nested folders. |
| Postman import / export, Hubble export | OK | Postman Collection **v2.1** (v2.0 is read too). Postman environment files are also supported. |
| Dark mode only, themable | OK | Every colour is a CSS custom property, and a theme is a JSON token map. |

### Decisions (confirmed with the user)
- **Platforms:** Windows + Linux.
- **Update host:** GitHub Releases.
- **Environments:** global environments, plus optional per-project variables that override them.
- **Structure:** Project → nested Folders → Requests.

### Defaults chosen (change if wanted)
- **Stack:** TypeScript, React 18, Vite through `electron-vite`, `electron-builder`, `electron-updater`.
- **Editor:** CodeMirror 6 for the body and response viewers. It's lighter than Monaco.
- **State:** Zustand in the renderer.
- **Secrets:** bearer tokens and variables marked *secret* are encrypted at rest with Electron `safeStorage`.
- **Code signing:** none for v1. Windows SmartScreen will warn until a certificate is added. That's a config change only.
- **Git:** the folder isn't a repo yet. It needs `git init` and a GitHub remote before releases can be published.
