import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { addFromMenu, expect, rename, test, treeRow, typeUrl } from './fixtures';

test('create a project, folder and request, then send it to the local server', async ({
  window: page,
  server,
  userDataDir,
}) => {
  await addFromMenu(page, 'project');
  await rename(page, 'E2E Project');
  await addFromMenu(page, 'folder');
  await rename(page, 'Users');
  await addFromMenu(page, 'request');
  await rename(page, 'Get echo');

  const request = treeRow(page, 'request', 'Get echo');
  await expect(request).toHaveAttribute('aria-level', '3');

  await typeUrl(page, `${server.url}/echo`);
  await page.getByTestId('send-button').click();

  await expect(page.getByTestId('status-pill')).toHaveText('200 OK');
  await expect(page.getByTestId('response-preview')).toContainText('"method": "GET"');

  // Sending flushes autosave, so the request is already on disk.
  const projectsDir = join(userDataDir, 'data', 'projects');
  const [file] = await readdir(projectsDir);
  expect(file).toBeDefined();
  const saved = await readFile(join(projectsDir, file ?? ''), 'utf8');
  expect(saved).toContain('"Get echo"');
  expect(saved).toContain(`${server.url}/echo`);
});

test('switching environment changes the resolved URL', async ({ window: page, server }) => {
  await addFromMenu(page, 'request'); // Creates "My Project" too.
  await rename(page, 'Echo');
  await typeUrl(page, '{{base}}/users');

  await page.getByTestId('env-picker').click();
  await page.getByTestId('env-manage').click();
  for (const name of ['Dev', 'Prod']) {
    await page.getByTestId('env-new').click();
    await page.getByTestId('env-name').fill(name);
    await page.getByTestId('env-vars-row-0-key').fill('base');
    await page.getByTestId('env-vars-row-0-value').fill(`${server.url}/echo/${name.toLowerCase()}`);
  }
  await page.getByTestId('environment-manager-close').click();

  const useEnvironment = async (name: string) => {
    await page.getByTestId('env-picker').click();
    await page
      .getByTestId(/^env-option-/)
      .filter({ hasText: name })
      .click();
    await expect(page.getByTestId('env-picker')).toContainText(name);
  };
  const sendAndExpectPath = async (path: string) => {
    await page.getByTestId('send-button').click();
    await expect(page.getByTestId('response-preview')).toContainText(`"url": "${path}"`);
  };

  await useEnvironment('Dev');
  await sendAndExpectPath('/echo/dev/users');
  await useEnvironment('Prod');
  await sendAndExpectPath('/echo/prod/users');
});

test('an edit made just before closing the window is saved', async ({
  app,
  window: page,
  userDataDir,
}) => {
  await addFromMenu(page, 'request');
  await rename(page, 'Last edit');
  const url = 'http://127.0.0.1:9/typed-just-before-close';
  await typeUrl(page, url);

  // Close at once, well inside the 500 ms autosave debounce: the close must wait for the save.
  const closed = app.waitForEvent('close');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await closed;

  const projectsDir = join(userDataDir, 'data', 'projects');
  const files = await readdir(projectsDir);
  const saved = await Promise.all(files.map((f) => readFile(join(projectsDir, f), 'utf8')));
  expect(saved.join('\n')).toContain(url);
});

test('quitting exits even when the bounds are already saved', async ({ app, window: page }) => {
  await expect(page.getByTestId('explorer')).toBeVisible();
  const child = app.process();
  const exited = new Promise<boolean>((resolve) => {
    child.once('exit', () => {
      resolve(true);
    });
    setTimeout(resolve, 10_000, false);
  });
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    // No bounds save on close, as if it had already finished when will-quit runs.
    for (const win of BrowserWindow.getAllWindows()) win.removeAllListeners('close');
    setTimeout(() => {
      electronApp.quit();
    }, 0);
  });
  const quit = await exited;
  if (!quit) child.kill('SIGKILL'); // Or the fixture would wait for it too.
  expect(quit).toBe(true);
});
