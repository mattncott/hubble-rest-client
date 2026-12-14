# Testing & Quality Gates

**Rule: no feature merges without its tests.** CI enforces this rule (§6). Reviewers aren't relied on to catch it.

## 1. The four test tiers

| Tier | Tool | What it proves | Speed | Runs on |
|---|---|---|---|---|
| Static analysis | `tsc --noEmit` (strict), ESLint, Prettier, CodeQL, `npm audit` | The code compiles, follows the rules and has no known vulnerabilities | seconds | every push and PR |
| Architecture | dependency-cruiser | The layering in architecture.md is respected (the equivalent of NetArchTest / ArchUnit) | seconds | every push and PR |
| Unit | Vitest (+ React Testing Library for components) | Each module works in isolation | < 30 s | every push and PR |
| Integration | Vitest (real fs, a real local HTTP server) + Playwright for Electron | The modules work together across real boundaries: disk, network, IPC and the UI | minutes | every PR, Windows and Linux |

## 2. Unit tests

- **Location:** next to the source as `foo.ts` → `foo.test.ts`. Being side by side makes a missing test obvious in review.
- **Scope:** pure logic and single classes, with their dependencies replaced by in-memory fakes of the interfaces (for example `InMemoryStorage implements StorageProvider`). No mocking library is used: the interfaces from architecture.md §3 are already the seam.
- **Must cover:**
  - `VariableResolver`: scope priority, nested variables, the cycle guard and unresolved variables.
  - Request building: params ↔ URL sync, body by type, the bearer header and default `Content-Type`.
  - Postman and Hubble converters: every row of the mapping table in data-model.md §5, plus the warnings.
  - Migrations: each `schemaVersion` step.
  - Renderer stores (Zustand) and key components: the key-value table, the URL bar, the status pill and the tree.
- **Coverage gate:** Vitest `coverage.thresholds` with `perFile: true`. Lines and branches must reach 80% in `src/main/**`, `src/shared/**` and `src/renderer/stores/**`, and 60% in `src/renderer/components/**`. Because the gate is per file, a new file with no tests fails CI even if the overall average looks fine.

## 3. Integration tests

Location: `test/integration/`, plus `test/e2e/` for the Electron UI.

| Suite | Real boundary | Examples |
|---|---|---|
| Storage | Filesystem (temp dir per test) | `JsonFileStorage` save → reload → equal. A crash during write leaves the old file intact. Secrets are encrypted on disk. An old schema file migrates. |
| HTTP engine | A local `node:http` server started by the test | Every method, JSON and urlencoded bodies, the bearer header, the reported timing and size, cancel, timeout, connection refused, 4xx and 5xx, non-UTF-8 bodies, gzip. |
| Import/Export | Fixture files in `test/fixtures/` | Real exported Postman v2.0 and v2.1 collections and environment files. Each is imported, exported again and compared. A Hubble export round-trips without loss. |
| Storage contract | Same suite runs against every `StorageProvider` | `describeStorageContract(makeProvider)` runs against `JsonFileStorage` and `InMemoryStorage`, and against any future provider. This is what makes swapping storage safe. |
| IPC | The `compose()` output called through the IPC handlers | Each channel in `ipc-contract.ts` has a handler, and the arguments and results pass validation. |
| E2E (Playwright for Electron) | The packaged app, a real window and a local server | Smoke flows: create a project → folder → request → send → see 200. Switch the environment and see the resolved URL change. Import a Postman file and see the tree appear. Export, then re-import. |

E2E runs on `windows-latest` and `ubuntu-latest` (under `xvfb-run`). Only a few flows are covered, chosen for confidence rather than for counting coverage.

## 4. Architecture tests (`.dependency-cruiser.cjs`)

These rules fail the build when they're broken:

| Rule | Why |
|---|---|
| `src/renderer/**` must not import `src/main/**`, `electron`, or Node built-ins (`fs`, `net`, `child_process`…) | The renderer is sandboxed, so all access goes through the preload bridge |
| `src/main/**` must not import `src/renderer/**` | Keeps the processes separate |
| `src/shared/**` imports nothing from `main`, `renderer` or `preload` | Shared code holds types and contracts only |
| Only `composition-root.ts` may import concrete implementations (`json-file-storage`, `safe-storage-cipher`, `noop-telemetry`, …) | Services depend on interfaces, which is what keeps implementations swappable |
| `src/main/services/import-export/**` must not import `http-engine` and the reverse | No hidden coupling between features |
| No circular dependencies anywhere | |
| No imports of `*.test.ts` or `test/**` from `src/**` | Test code never ships |

There is also one small Vitest test that checks every `ipc-contract.ts` channel has both a preload wrapper and a main handler.

## 5. Static analysis

| Check | Config |
|---|---|
| TypeScript | `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride` |
| ESLint | `typescript-eslint` `strict-type-checked`, `eslint-plugin-react-hooks`, `eslint-plugin-react`, `no-floating-promises`. Electron-specific rules: no `nodeIntegration: true`, no `contextIsolation: false`, no `shell.openExternal` with an unvalidated URL |
| Prettier | `--check` in CI, and formatting on save locally |
| CodeQL | GitHub `codeql-action` for JavaScript/TypeScript, run on each PR and weekly |
| Dependencies | `npm audit --audit-level=high` in CI, plus Dependabot PRs every week |
| Commit messages | `commitlint` (Conventional Commits) on the PR title, which becomes the squash commit that release-please reads |

A local pre-commit hook (`simple-git-hooks` + `lint-staged`) runs ESLint and Prettier on staged files. CI runs the full set anyway, so the hook only gives faster feedback.

## 6. CI pipeline (`.github/workflows/`)

One workflow per trigger; shared jobs live in reusable workflows (`_checks.yml`, `_codeql.yml`)
and shared steps in the `.github/actions/setup` composite action.

```
pull-request.yml (every PR)            main.yml (push to main, weekly)
 ├─ checks  → _checks.yml               ├─ checks  → _checks.yml
 ├─ codeql  → _codeql.yml               ├─ codeql  → _codeql.yml
 └─ pr-title: commitlint on the title   └─ release-please (after both pass; pushes only)

_checks.yml
 ├─ static : typecheck · lint · format:check · npm audit                 (ubuntu)
 ├─ arch   : depcruise                                                   (ubuntu)
 ├─ test   : vitest run --coverage  (unit + integration, perFile gate)   (ubuntu, windows)
 └─ e2e    : build unpacked app → playwright                             (ubuntu+xvfb, windows)

release.yml (release published, or run by hand) → build + upload installers (windows, ubuntu)
```

Branch protection on `main` requires all of these to pass, plus one approved review once the team has more than one person.

## 7. npm scripts

```json
"typecheck":   "tsc -p tsconfig.json --noEmit",
"lint":        "eslint .",
"format:check":"prettier --check .",
"arch":        "depcruise src --config .dependency-cruiser.cjs",
"test":        "vitest run",
"test:cov":    "vitest run --coverage",
"test:e2e":    "electron-vite build && playwright test",
"verify":      "npm run typecheck && npm run lint && npm run format:check && npm run arch && npm run test:cov"
```

`npm run verify` runs the same checks as CI, except E2E.

## 8. Definition of Done for a feature

A feature PR is mergeable only when:
1. Unit tests cover the new logic, and the per-file coverage gate passes.
2. If the feature crosses a boundary (disk, network, IPC or a new import format), it has an integration test.
3. If it adds a new user-visible flow, it has an E2E smoke step.
4. Static analysis and architecture checks pass.
5. The commit message follows Conventional Commits (`feat:` or `fix:`), so the version bump is correct.

Points 1, 4 and 5 are enforced by CI. Points 2 and 3 appear as checkboxes in the PR template.
