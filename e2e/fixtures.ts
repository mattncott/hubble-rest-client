/**
 * Playwright fixtures: every test gets a fresh temp data folder (HUBBLE_USER_DATA_DIR, so the
 * real user data is never touched), its own app instance and a local HTTP test server.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  _electron as electron,
  test as base,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { USER_DATA_DIR_ENV } from '../src/shared/constants';
import { startTestServer, type TestServer } from '../test/support/test-server';

export { expect };

export const FIXTURES = join(import.meta.dirname, '..', 'test', 'fixtures', 'postman');

interface Fixtures {
  userDataDir: string;
  app: ElectronApplication;
  window: Page;
  server: TestServer;
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring.
  userDataDir: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'hubble-e2e-'));
    await use(dir);
    // Retries cover Windows briefly holding files after the app exits.
    await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  },

  app: async ({ userDataDir }, use) => {
    const app = await launchApp(userDataDir);
    await use(app);
    await app.close();
  },

  window: async ({ app }, use) => {
    const page = await app.firstWindow();
    await expect(page.getByTestId('explorer')).toBeVisible();
    await use(page);
  },

  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring.
  server: async ({}, use) => {
    const server = await startTestServer();
    await use(server);
    await server.close();
  },
});

/** Starts the built app on `userDataDir` (the fixture's, or again to test a restart). */
export function launchApp(userDataDir: string): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // A dev-server URL would make the app load (and trust) that instead of the build.
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value;
  }
  env[USER_DATA_DIR_ENV] = userDataDir;
  // Ubuntu CI runners cannot start Chromium's setuid sandbox.
  const sandbox = process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [];
  return electron.launch({ args: [...sandbox, '.'], env });
}

// ── UI helpers ────────────────────────────────────────────────────────────

export async function addFromMenu(
  page: Page,
  what: 'project' | 'folder' | 'request' | 'import',
): Promise<void> {
  await page.getByTestId('explorer-add').click();
  await page.getByTestId(`add-${what}`).click();
}

/** Finishes the inline rename that follows creating an item. */
export async function rename(page: Page, name: string): Promise<void> {
  const input = page.getByTestId('rename-input');
  await input.fill(name);
  await input.press('Enter');
  await expect(input).toBeHidden();
}

/** Replaces the URL in the CodeMirror URL bar. */
export async function typeUrl(page: Page, url: string): Promise<void> {
  await page.getByTestId('url-input').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(url);
  await expect(page.getByTestId('url-input')).toHaveText(url);
}

export async function importFile(page: Page, path: string): Promise<void> {
  await addFromMenu(page, 'import');
  await page.getByTestId('import-file-input').setInputFiles(path);
  await expect(page.getByTestId('import-summary')).toBeVisible();
}

export const treeRow = (page: Page, kind: 'project' | 'folder' | 'request', name: string) =>
  page.getByTestId(new RegExp(`^tree-${kind}-`)).filter({ hasText: name });
