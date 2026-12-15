/**
 * Architecture rules (designs/testing.md §4). `npm run arch` fails when any is broken.
 * Co-located `*.test.ts(x)` files are part of the graph so that test code can be kept out of
 * shipped code; the layering rules below therefore skip them on the `from` side where tests
 * legitimately need the real thing (e.g. a test of JsonFileStorage imports JsonFileStorage).
 */
const TEST_FILE = '\\.test\\.tsx?$';

/** Implementations that services must reach through an interface, never directly. */
const CONCRETE_IMPLEMENTATIONS = [
  '^src/main/services/storage/json-file-storage\\.ts$',
  '^src/main/services/secrets/safe-storage-cipher\\.ts$',
  '^src/main/services/telemetry/noop-telemetry\\.ts$',
  '^src/main/services/file-dialogs\\.ts$',
];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'renderer-not-to-main',
      comment:
        'The renderer is sandboxed: it reaches the main process only through the preload bridge.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/main/' },
    },
    {
      name: 'renderer-not-to-electron',
      comment:
        'The renderer is sandboxed: Electron APIs are only available through the preload bridge.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^node_modules/electron/' },
    },
    {
      name: 'renderer-not-to-node-builtins',
      comment:
        'The renderer is sandboxed: Node built-ins (fs, net, child_process…) are not available.',
      severity: 'error',
      from: { path: '^src/renderer/', pathNot: TEST_FILE },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'main-not-to-renderer',
      comment: 'Keeps the processes separate.',
      severity: 'error',
      from: { path: '^src/main/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'shared-stays-shared',
      comment: 'Shared code holds types and contracts only, so it imports no process code.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/(main|renderer|preload)/' },
    },
    {
      name: 'shared-not-to-node-builtins',
      comment:
        'Shared code is bundled into the sandboxed renderer too, so it may not use Node built-ins.',
      severity: 'error',
      from: { path: '^src/shared/', pathNot: TEST_FILE },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'tough-cookie-only-in-cookie-jar',
      comment:
        'Cookie handling (matching, persistence, sealing) lives in one place: cookie-jar.ts.',
      severity: 'error',
      from: { path: '^src/', pathNot: ['^src/main/services/cookie-jar\\.ts$', TEST_FILE] },
      to: { path: '^node_modules/tough-cookie/' },
    },
    {
      name: 'oauth-not-to-cookie-jar',
      comment: 'Token requests never carry cookies: the OAuth client must not reach the jar.',
      severity: 'error',
      from: { path: '^src/main/services/oauth\\.ts$' },
      to: { path: '^src/main/services/cookie-jar\\.ts$' },
    },
    {
      name: 'only-composition-root-imports-implementations',
      comment: 'Services depend on interfaces, which keeps implementations swappable.',
      severity: 'error',
      from: { path: '^src/', pathNot: ['^src/main/composition-root\\.ts$', TEST_FILE] },
      to: { path: CONCRETE_IMPLEMENTATIONS },
    },
    {
      name: 'only-composition-root-uses-electron-updater',
      comment:
        'The real updater is injected; update-service only borrows its types to describe the slice it uses.',
      severity: 'error',
      from: { path: '^src/', pathNot: ['^src/main/composition-root\\.ts$', TEST_FILE] },
      to: { path: '^node_modules/electron-updater/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'services-are-injected',
      comment:
        'Services are constructed in the composition root and injected; elsewhere only their types may be imported.',
      severity: 'error',
      from: { path: '^src/', pathNot: ['^src/main/composition-root\\.ts$', TEST_FILE] },
      to: {
        path: [
          '^src/main/services/http-engine\\.ts$',
          '^src/main/services/variable-resolver\\.ts$',
          '^src/main/services/import-export/import-export-service\\.ts$',
          '^src/main/services/update-service\\.ts$',
          '^src/main/services/cookie-jar\\.ts$',
          '^src/main/services/oauth\\.ts$',
        ],
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'http-transport-only-behind-http-engine',
      comment:
        'The transport is the engine’s default fetch: only the engine (and the composition root) may use it; elsewhere only its types.',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot: [
          '^src/main/composition-root\\.ts$',
          '^src/main/services/http-engine\\.ts$',
          TEST_FILE,
        ],
      },
      to: { path: '^src/main/services/http-transport\\.ts$', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'import-export-not-to-http-engine',
      comment: 'No hidden coupling between features.',
      severity: 'error',
      from: { path: '^src/main/services/import-export/' },
      to: { path: '^src/main/services/http-engine\\.ts$' },
    },
    {
      name: 'http-engine-not-to-import-export',
      comment: 'No hidden coupling between features.',
      severity: 'error',
      from: { path: '^src/main/services/http-engine\\.ts$' },
      to: { path: '^src/main/services/import-export/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'src-not-to-tests',
      comment: 'Test code never ships.',
      severity: 'error',
      from: { path: '^src/', pathNot: TEST_FILE },
      to: { path: ['^test/', '^e2e/', TEST_FILE] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    // Count type-only imports too: a type import from main into the renderer is still coupling.
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.test.json' },
  },
};
