/** Dynamic variables: generated values and values taken from another request's response. */
import type { Page } from '@playwright/test';
import { addFromMenu, expect, rename, test, treeRow, typeUrl } from './fixtures';

async function newRequest(page: Page, name: string, url: string): Promise<void> {
  await addFromMenu(page, 'request');
  await rename(page, name);
  await typeUrl(page, url);
}

/** Opens the project variables of the active request's project. */
async function openProjectVariables(page: Page): Promise<void> {
  await page.getByTestId('env-picker').click();
  await page.getByTestId('env-manage').click();
  await page.getByTestId('env-list-project').click();
}

const preview = (page: Page) => page.getByTestId('response-preview');

test('a generated variable gets one fresh value per send', async ({ window: page, server }) => {
  // Typed before the variable exists, so autocomplete does not interfere.
  await newRequest(page, 'Echo', `${server.url}/echo?a={{id}}&b={{id}}`);

  await openProjectVariables(page);
  await page.getByTestId('project-vars-row-0-key').fill('id');
  await page.getByTestId('project-vars-row-0-kind').selectOption('generated');
  await expect(page.getByTestId('dynamic-generator')).toHaveValue('uuid');
  await page.getByTestId('dynamic-test').click();
  await expect(page.getByTestId('dynamic-test-result')).toHaveText(/^[0-9a-f-]{36}$/);
  await page.getByTestId('dynamic-done').click();
  await expect(page.getByTestId('project-vars-row-0-dynamic')).toHaveText('UUID');
  await page.getByTestId('environment-manager-close').click();

  const sentIds = async (): Promise<string[]> => {
    await page.getByTestId('send-button').click();
    await expect(page.getByTestId('status-pill')).toHaveText('200 OK');
    const match = /"url": "\/echo\?a=([0-9a-f-]{36})&b=([0-9a-f-]{36})"/.exec(
      (await preview(page).textContent()) ?? '',
    );
    expect(match).not.toBeNull();
    return [match?.[1] ?? '', match?.[2] ?? ''];
  };
  const [a1, b1] = await sentIds();
  expect(a1).toBe(b1);
  const [a2] = await sentIds();
  expect(a2).not.toBe(a1);
});

test('a from-response variable reuses the source response until it expires', async ({
  window: page,
  server,
}) => {
  await newRequest(page, 'Login', `${server.url}/echo/abc123`);
  await newRequest(page, 'Use token', `${server.url}/echo?from={{token}}`);

  await openProjectVariables(page);
  await page.getByTestId('project-vars-row-0-key').fill('token');
  await page.getByTestId('project-vars-row-0-kind').selectOption('response');
  await page.getByTestId('dynamic-request').selectOption({ label: 'Login' });
  await page.getByTestId('dynamic-path').fill('$.url');
  await expect(page.getByTestId('dynamic-policy')).toHaveValue('expired');
  // Test sends Login once: that response is then reused for 5 minutes.
  await page.getByTestId('dynamic-test').click();
  await expect(page.getByTestId('dynamic-test-result')).toHaveText('/echo/abc123');
  await page.getByTestId('dynamic-done').click();
  await expect(page.getByTestId('project-vars-row-0-dynamic')).toHaveText(
    'Login → $.url · when expired 5m',
  );
  await page.getByTestId('environment-manager-close').click();

  for (let i = 0; i < 2; i++) {
    await page.getByTestId('send-button').click();
    await expect(page.getByTestId('status-pill')).toHaveText('200 OK');
    await expect(preview(page)).toContainText('abc123');
  }

  // Hovering the variable shows its kind, not a value.
  await page.getByTestId('url-input').getByText('{{token}}').hover();
  await expect(page.getByTestId('variable-tooltip')).toContainText('From response: Login');

  await treeRow(page, 'request', 'Login').click();
  await page.getByTestId('response-history-button').click();
  await expect(page.getByTestId('history-entry-0')).toContainText('200');
  await expect(page.getByTestId('history-entry-1')).toBeHidden();
});
