import type { ElectronApplication, Page } from '@playwright/test';
import { addFromMenu, expect, launchApp, rename, test } from './fixtures';

function setWindowSize(app: ElectronApplication, width: number, height: number): Promise<void> {
  return app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setSize(w, h);
    },
    [width, height] as const,
  );
}

function windowSize(app: ElectronApplication): Promise<number[] | undefined> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getSize());
}

/** The page never scrolls sideways, and Send is fully on screen. */
async function expectSendReachable(page: Page): Promise<void> {
  await expect(page.getByTestId('send-button')).toBeInViewport({ ratio: 1 });
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(innerWidth);
}

test('a narrow window stacks the panes and keeps Send on screen', async ({ app, window: page }) => {
  await addFromMenu(page, 'request');
  await rename(page, 'Narrow');

  await setWindowSize(app, 1000, 900);
  await expect.poll(() => windowSize(app)).toEqual([1000, 900]);
  // Below 1100 px the request and response panes stack.
  await expect(page.locator('.workspace')).toHaveClass(/\bstacked\b/);
  await expectSendReachable(page);

  // Smaller than the minimum: the window stays at 800×560.
  await setWindowSize(app, 700, 500);
  await expect.poll(() => windowSize(app)).toEqual([800, 560]);
  await expectSendReachable(page);
});

test('window bounds and expanded folders survive a restart', async ({ userDataDir }) => {
  const first = await launchApp(userDataDir);
  const page = await first.firstWindow();
  await expect(page.getByTestId('explorer')).toBeVisible();
  await addFromMenu(page, 'request');
  await rename(page, 'Kept');
  const project = page.getByTestId(/^tree-project-/);
  await expect(project).toHaveAttribute('aria-expanded', 'true');
  await project.click(); // Collapse: without the saved state the first project opens expanded.
  await expect(project).toHaveAttribute('aria-expanded', 'false');
  // A spot inside the primary display's work area, so it is restored as it was.
  const placed = await first.evaluate(({ BrowserWindow, screen }) => {
    const area = screen.getPrimaryDisplay().workArea;
    const bounds = { x: area.x + 60, y: area.y + 70, width: 1000, height: 700 };
    BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
    return bounds;
  });
  await first.close();

  const second = await launchApp(userDataDir);
  try {
    const again = await second.firstWindow();
    await expect(again.getByTestId(/^tree-project-/)).toHaveAttribute('aria-expanded', 'false');
    const bounds = await second.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.getBounds(),
    );
    expect(bounds).toEqual(placed);
  } finally {
    await second.close();
  }
});

test('the multipart value column takes the remaining width', async ({ window: page }) => {
  await addFromMenu(page, 'request');
  await rename(page, 'Upload');
  await page.getByTestId('method-button').click();
  await page.getByTestId('method-option-POST').click();
  await page.getByTestId('request-tab-body').click();
  await page.getByTestId('body-type').selectOption('multipart');
  const width = async (selector: string) =>
    (await page.getByTestId('multipart-table').locator(selector).boundingBox())?.width ?? 0;
  const [key, value, desc] = [
    await width('th.kv-key'),
    await width('th.kv-value'),
    await width('th.kv-desc'),
  ];
  expect(value).toBeGreaterThan(key * 2);
  expect(value).toBeGreaterThan(desc * 2);
  const input = await width('[data-testid="multipart-row-0-value"]');
  const kind = await width('[data-testid="multipart-row-0-kind"]');
  expect(input + kind).toBeGreaterThan(value * 0.85); // The input fills the cell.
});
