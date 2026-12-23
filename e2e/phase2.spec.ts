/** Phase 2 smoke flows: bodies, auth, Copy as cURL, history, row reorder and cookies. */
import type { Page } from '@playwright/test';
import { addFromMenu, expect, rename, test, typeUrl } from './fixtures';

async function newRequest(page: Page, name: string, url: string): Promise<void> {
  await addFromMenu(page, 'request');
  await rename(page, name);
  await typeUrl(page, url);
}

async function useMethod(page: Page, method: string): Promise<void> {
  await page.getByTestId('method-button').click();
  await page.getByTestId(`method-option-${method}`).click();
  await expect(page.getByTestId('method-button')).toContainText(method);
}

const preview = (page: Page) => page.getByTestId('response-preview');

test('send a raw XML body with its content type', async ({ window: page, server }) => {
  await newRequest(page, 'Raw', `${server.url}/echo`);
  await useMethod(page, 'POST');
  await page.getByTestId('request-tab-body').click();
  await page.getByTestId('body-type').selectOption('raw');
  await page.getByTestId('body-raw-language').selectOption('xml');
  await page.getByTestId('body-raw-editor').locator('.cm-content').click();
  await page.keyboard.type('note=raw body');

  await page.getByTestId('send-button').click();
  await expect(page.getByTestId('status-pill')).toHaveText('200 OK');
  await expect(preview(page)).toContainText('"content-type": "application/xml"');
  await expect(preview(page)).toContainText('"body": "note=raw body"');
});

test('send with Basic auth', async ({ window: page, server }) => {
  await newRequest(page, 'Basic', `${server.url}/echo`);
  await page.getByTestId('request-tab-auth').click();
  await page.getByTestId('auth-type').selectOption('basic');
  await page.getByTestId('auth-username').fill('ada');
  await page.getByTestId('auth-password').fill('secret');
  // Hidden like a password input, until Show.
  await expect(page.getByTestId('auth-password')).toHaveCSS('-webkit-text-security', 'disc');
  await page.getByTestId('auth-password-toggle').click();
  await expect(page.getByTestId('auth-password')).toHaveCSS('-webkit-text-security', 'none');
  await page.getByTestId('auth-password-toggle').click();
  await expect(page.getByTestId('auth-password')).toHaveCSS('-webkit-text-security', 'disc');

  await page.getByTestId('send-button').click();
  await expect(preview(page)).toContainText(
    `"authorization": "Basic ${Buffer.from('ada:secret').toString('base64')}"`,
  );
});

test('Copy as cURL puts the command on the clipboard', async ({ app, window: page, server }) => {
  await app.evaluate(({ clipboard }) => clipboard.writeText('before'));
  await newRequest(page, 'Curl me', `${server.url}/echo`);
  await page.getByTestId('send-menu-button').click();
  await expect(page.getByTestId('copy-curl')).toHaveText('Copy as cURL (bash)');
  await page.getByTestId('copy-curl').click();
  await expect(page.getByTestId('toast-success')).toContainText('Copied as cURL');

  const clipboard = await app.evaluate(({ clipboard }) => clipboard.readText());
  // The OS clipboard may hand back CRLF line endings (Windows).
  expect(clipboard.replaceAll('\r\n', '\n')).toBe(
    `curl --globoff \\\n  -X 'GET' \\\n  '${server.url}/echo'`,
  );
});

test('history shows a previous response', async ({ window: page, server }) => {
  await newRequest(page, 'History', `${server.url}/status/201`);
  await page.getByTestId('send-button').click();
  await expect(page.getByTestId('status-pill')).toHaveText('201 Created');
  await typeUrl(page, `${server.url}/status/404`);
  await page.getByTestId('send-button').click();
  await expect(page.getByTestId('status-pill')).toHaveText('404 Not Found');

  await page.getByTestId('response-history-button').click();
  await expect(page.getByTestId('history-entry-0')).toContainText('404');
  await page.getByTestId('history-entry-1').click();
  await expect(page.getByTestId('history-banner')).toContainText(`GET ${server.url}/status/201`);
  await expect(page.getByTestId('status-pill')).toHaveText('201 Created');

  await page.getByTestId('history-back').click();
  await expect(page.getByTestId('history-banner')).toBeHidden();
  await expect(page.getByTestId('status-pill')).toHaveText('404 Not Found');
});

test('reorder header and param rows with the keyboard', async ({ window: page, server }) => {
  await newRequest(page, 'Reorder', `${server.url}/echo`);
  await page.getByTestId('request-tab-headers').click();
  await page.getByTestId('headers-row-0-key').fill('X-First');
  await page.getByTestId('headers-row-1-key').fill('X-Second');

  await page.getByTestId('headers-row-1-key').press('Alt+ArrowUp');
  await expect(page.getByTestId('headers-row-0-key')).toHaveText('X-Second');
  await expect(page.getByTestId('headers-row-1-key')).toHaveText('X-First');
  await expect(page.getByTestId('headers-row-0-key')).toBeFocused();

  // Params reorder rewrites the URL's query too.
  await page.getByTestId('request-tab-params').click();
  await page.getByTestId('params-row-0-key').fill('a');
  await page.getByTestId('params-row-1-key').fill('b');
  await expect(page.getByTestId('url-input')).toHaveText(`${server.url}/echo?a&b`);
  await page.getByTestId('params-row-0-key').press('Alt+ArrowDown');
  await expect(page.getByTestId('url-input')).toHaveText(`${server.url}/echo?b&a`);

  await page.getByTestId('send-button').click();
  await expect(preview(page)).toContainText('"url": "/echo?b&a"');
});

test('the cookies manager lists a cookie after a Set-Cookie response', async ({
  window: page,
  server,
}) => {
  await newRequest(page, 'Login', `${server.url}/set-cookie?c=sid=CookieValue1`);
  await page.getByTestId('send-button').click();
  await expect(page.getByTestId('status-pill')).toHaveText('200 OK');

  await page.getByTestId('activity-cookies').click();
  const domain = page.getByTestId('cookies-domain-127.0.0.1');
  await expect(domain).toContainText('sid');
  await expect(page.getByTestId('cookies-modal')).not.toContainText('CookieValue1');

  await page.getByTestId('cookie-delete-127.0.0.1-sid').click();
  await expect(page.getByTestId('cookies-empty')).toBeVisible();
});
