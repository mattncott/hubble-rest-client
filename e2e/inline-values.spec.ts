/** Inline dynamic values: picked from the `{{` dropdown, belonging to one request. */
import type { Page } from '@playwright/test';
import { addFromMenu, expect, rename, test, typeUrl } from './fixtures';

async function newRequest(page: Page, name: string, url: string): Promise<void> {
  await addFromMenu(page, 'request');
  await rename(page, name);
  await typeUrl(page, url);
}

const option = (page: Page, label: string) =>
  page.locator('.cm-tooltip-autocomplete li').filter({ hasText: label });
const preview = (page: Page) => page.getByTestId('response-preview');

test('pick a generated value in a JSON body', async ({ window: page, server }) => {
  await newRequest(page, 'Create', `${server.url}/echo`);
  await page.getByTestId('method-button').click();
  await page.getByTestId('method-option-POST').click();
  await page.getByTestId('request-tab-body').click();
  await page.getByTestId('body-type').selectOption('json');
  const body = page.getByTestId('body-editor').locator('.cm-content');
  await body.click();
  await page.keyboard.type('["');
  for (let i = 0; i < 2; i++) {
    await page.keyboard.type('{{first');
    await option(page, 'First name').click();
    if (i === 0) await page.keyboard.type('/');
  }
  await expect(body.getByTestId('tag-chip')).toHaveText([
    'Generated ⇒ First name',
    'Generated ⇒ First name',
  ]);

  await page.getByTestId('send-button').click();
  await expect(page.getByTestId('status-pill')).toHaveText('200 OK');
  await expect(preview(page)).toContainText(/"body": "\[\\"[A-Z][a-z]+\/[A-Z][a-z]+\\"\]"/);
});

test('chain a value from another request in the URL', async ({ window: page, server }) => {
  await newRequest(page, 'Login', `${server.url}/echo/abc123`);
  await newRequest(page, 'Use it', `${server.url}/echo?from=`);
  await page.getByTestId('url-input').click();
  await page.keyboard.press('End');
  await page.keyboard.type('{{resp');
  await option(page, 'From response').click();

  // Settings open straight away; closing them without a choice leaves an incomplete tag.
  await page.getByTestId('dynamic-done').click();
  const chip = page.getByTestId('url-input').getByTestId('tag-chip');
  await expect(chip).toHaveText('Response ⇒ choose a request → $');
  await expect(chip).toHaveClass(/cm-var-missing/);

  await chip.click();
  await page.getByTestId('dynamic-request').selectOption({ label: 'Login' });
  await page.getByTestId('dynamic-path').fill('$.url');
  await page.getByTestId('dynamic-test').click();
  await expect(page.getByTestId('dynamic-test-result')).toHaveText('/echo/abc123');
  await page.getByTestId('dynamic-done').click();
  await expect(chip).toHaveText('Response ⇒ Login → $.url');

  await page.getByTestId('send-button').click();
  await expect(preview(page)).toContainText('"url": "/echo?from=/echo/abc123"');

  // The keyboard route, then Backspace and undo take the chip as one unit.
  await page.getByTestId('url-input').press('End');
  await page.keyboard.press('Alt+Enter');
  await expect(page.getByTestId('dynamic-path')).toHaveValue('$.url');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('url-input')).toBeFocused();
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('url-input')).toHaveText(`${server.url}/echo?from=`);
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(chip).toHaveText('Response ⇒ Login → $.url');
});

test('pick values in params and header cells, moving on with Tab', async ({
  window: page,
  server,
}) => {
  await newRequest(page, 'Login', `${server.url}/echo/abc123`);
  await newRequest(page, 'Cells', `${server.url}/echo`);
  await page.getByTestId('params-row-0-key').click();
  await page.keyboard.type('name');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('params-row-0-value')).toBeFocused();
  await page.keyboard.type('{{first');
  await expect(option(page, 'First name')).toBeVisible();
  await expect(async () => {
    await page.keyboard.press('Enter'); // CodeMirror ignores Enter just after the list opens.
    await expect(option(page, 'First name')).toBeHidden({ timeout: 200 });
  }).toPass();
  const generated = 'Generated ⇒ First name';
  await expect(page.getByTestId('params-row-0-value')).toHaveText(generated);
  await expect(page.getByTestId('url-input')).toHaveText(`${server.url}/echo?name=${generated}`);

  await page.getByTestId('request-tab-headers').click();
  await page.getByTestId('headers-row-0-key').fill('X-From');
  await page.getByTestId('headers-row-0-value').click();
  await page.keyboard.type('id={{resp');
  await option(page, 'From response').click();
  await page.getByTestId('dynamic-request').selectOption({ label: 'Login' });
  await page.getByTestId('dynamic-path').fill('$.url');
  await page.getByTestId('dynamic-done').click();
  await expect(page.getByTestId('headers-row-0-value')).toHaveText('id=Response ⇒ Login → $.url');

  await page.getByTestId('send-button').click();
  await expect(preview(page)).toContainText(/"url": "\/echo\?name=[A-Z][a-z]+"/);
  await expect(preview(page)).toContainText('"x-from": "id=/echo/abc123"');
});

test('a hidden token keeps its text to itself, and Enter right after typing never sends', async ({
  window: page,
  server,
}) => {
  await newRequest(page, 'Auth', `${server.url}/echo`);
  await page.getByTestId('url-input').press('End');
  await page.keyboard.type('/{{uuid');
  await page.keyboard.press('Enter'); // Before the dropdown is ready.
  await expect(option(page, 'UUID')).toBeVisible();
  await option(page, 'UUID').click();
  await expect(page.getByTestId('url-input')).toHaveText(`${server.url}/echo/Generated ⇒ UUID`);
  await expect(page.getByTestId('status-pill')).toHaveCount(0);

  await page.getByTestId('request-tab-auth').click();
  await page.getByTestId('auth-type').selectOption('bearer');
  await page.getByTestId('auth-token').click();
  await page.keyboard.type('sekret-{{first');
  await option(page, 'First name').click();

  // What a screen reader gets, as for a password input.
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const field = nodes.find((n) => n.role?.value === 'textbox' && n.name?.value === 'Token');
  expect(field?.value?.value).toMatch(/^•+$/);
  expect(JSON.stringify(nodes)).not.toMatch(/sekret|First name/);
  await page.keyboard.press('Alt+Enter');
  await expect(page.getByTestId('dynamic-editor')).toBeHidden();

  await page.getByTestId('send-button').click();
  await expect(preview(page)).toContainText(/"authorization": "Bearer sekret-[A-Z][a-z]+"/);
});
