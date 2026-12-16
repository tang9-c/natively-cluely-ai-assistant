import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('Tab cannot accept a card behind three visible speaker confirmations', async ({ page }) => {
  await openOverlay(page);
  await page.evaluate(() => {
    const { emit } = window.overlayTest;
    for (let i = 1; i <= 4; i++) {
      emit('onIntelligenceDynamicAction', { action: {
        id: String(i), type: 'action-' + i, createdAt: Date.now(), priority: 10 - i,
        productContract: { userAction: 'action', outputType: 'reply' },
        speakerConfirmation: i < 4 ? { segmentId: String(i), text: 'confirm' } : undefined,
      } });
    }
    (document.activeElement as HTMLElement)?.blur();
  });
  await expect(page.locator('[data-dynamic-action-id]')).toHaveCount(3);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => window.overlayTest.calls.some(([key]) => key === 'acceptDynamicAction'))).toBe(false);
  await expect(page.locator('body')).not.toBeFocused();
});
