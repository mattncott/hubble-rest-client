import { defineConfig } from '@playwright/test';

/** E2E against the built app (`npm run test:e2e` builds first). See e2e/fixtures.ts. */
export default defineConfig({
  testDir: 'e2e',
  // One Electron app at a time: steadier on small CI runners, and each test still gets
  // its own data folder and test server.
  workers: 1,
  timeout: 60_000,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
});
