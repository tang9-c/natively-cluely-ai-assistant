import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('only terminal capture failure reopens a collapsed overlay', async ({ page }) => {
  await openOverlay(page);
  const shell = page.locator('[data-overlay-interactive="true"]');
  await page.evaluate(() => window.overlayTest.emit('onToggleExpand', undefined));
  await expect(shell).toHaveCount(0);
  await page.evaluate(async () => {
    for (let i = 0; i < 3; i++) {
      window.overlayTest.emit('onAudioCaptureFailed', { channel: 'system', state: 'recovering' });
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(shell).toHaveCount(0);
  await page.evaluate(() => window.overlayTest.emit('onAudioCaptureFailed', {
    channel: 'system', state: 'failed', terminal: true, message: 'fixture terminal',
  }));
  await expect(page.getByText('fixture terminal', { exact: true })).toBeVisible();
});
