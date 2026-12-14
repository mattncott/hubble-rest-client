import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, FIXTURES, importFile, test, treeRow } from './fixtures';

const PETSTORE = join(FIXTURES, 'petstore.postman_collection.v2.1.json');

/** Imported projects start collapsed; open the project and check its top-level items. */
async function expectPetstoreTree(page: Page): Promise<void> {
  const project = treeRow(page, 'project', 'Petstore API');
  await expect(project).toHaveAttribute('aria-expanded', 'false');
  await project.click();
  await expect(treeRow(page, 'folder', 'Pets')).toBeVisible();
  await expect(treeRow(page, 'folder', 'Auth')).toBeVisible();
  await expect(treeRow(page, 'request', 'Health check')).toBeVisible();
  await expect(treeRow(page, 'request', 'Upload photo')).toBeVisible();
}

test('importing a Postman collection shows its tree', async ({ window: page }) => {
  await importFile(page, PETSTORE);
  await expect(page.getByTestId('import-summary')).toContainText(
    'Imported Postman collection: 1 project(s), 9 request(s), 0 environment(s).',
  );
  await expect(page.getByTestId('import-warnings')).toBeVisible();
  await page.getByTestId('import-done').click();

  await expectPetstoreTree(page);
});

test('export a project, delete it, and import the export again', async ({ app, window: page }) => {
  await importFile(page, PETSTORE);
  await page.getByTestId('import-done').click();

  // The native save dialog would block the test; answer it from the main process instead.
  const exportPath = test.info().outputPath('petstore.hubble.json');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath });
  }, exportPath);

  const project = treeRow(page, 'project', 'Petstore API');
  await project.click({ button: 'right' });
  await page.getByTestId('ctx-export').click();
  await expect(page.getByTestId('export-hubble-project')).toBeChecked();
  await page.getByTestId('export-run').click();
  await expect(page.getByTestId('toast-success')).toContainText(`Exported to ${exportPath}`);

  const exported = JSON.parse(await readFile(exportPath, 'utf8')) as unknown;
  expect(JSON.stringify(exported)).toContain('"Petstore API"');

  await project.click({ button: 'right' });
  await page.getByTestId('ctx-delete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('tree-empty')).toBeVisible();

  await importFile(page, exportPath);
  await expect(page.getByTestId('import-summary')).toContainText(
    '1 project(s), 9 request(s), 0 environment(s).',
  );
  await page.getByTestId('import-done').click();

  await expectPetstoreTree(page);
});
