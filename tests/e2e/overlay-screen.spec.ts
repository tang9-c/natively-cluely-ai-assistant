import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('regional capture is consumed once even before the next React commit', async ({ page }) => {
  await openOverlay(page);
  await page.evaluate(async () => {
    const { results, emit } = window.overlayTest;
    results.takeSelectiveScreenshot = { path: 'region.png', preview: '', accessToken: 'region' };
    document.querySelector<HTMLButtonElement>('[aria-label="进行区域截图"]')!.click();
    await Promise.resolve();
    emit('onGlobalShortcut', { action: 'whatToAnswer' });
  });
  await expect(page.getByText('已附带截图', { exact: true })).toBeVisible();
  await page.getByText('该说什么？', { exact: true }).click();
  const images = await page.evaluate(() => window.overlayTest.calls
    .filter(([key]) => key === 'generateWhatToSay').map(call => call[2] ?? []));
  expect(images).toEqual([['region'], []]);
});
