import type { ElectronApplication, Page } from '@playwright/test';
import { addFromMenu, expect, rename, test } from './fixtures';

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
