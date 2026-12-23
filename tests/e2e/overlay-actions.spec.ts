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

test('pending confirmation blocks automatic and keyboard execution until confirmed', async ({ page }) => {
  await page.clock.install();
  await openOverlay(page);
  await page.evaluate(() => {
    window.overlayTest.results.confirmDynamicActionSpeaker = { success: true };
    window.overlayTest.emit('onIntelligenceDynamicAction', { action: {
      id: 'pending', type: 'discovery_question', priority: 10, createdAt: Date.now(),
      productContract: { userAction: 'action', outputType: 'reply' },
      confidence: 1, autoTriggerEligible: true, autoSurfacePolicy: 'auto',
      speakerConfirmation: { speaker: 'interviewer', timestamp: 1, text: 'confirm' },
    } });
  });
  const confirm = page.getByRole('button', { name: '确认此段相关动作', exact: true });
  await expect(confirm).toBeVisible();
  await page.clock.fastForward(6000);
  await page.keyboard.press('Tab');
  const accepted = () => page.evaluate(() => window.overlayTest.calls
    .filter(([name]) => name === 'acceptDynamicAction').map(([, id]) => id));
  expect(await accepted()).toEqual([]);
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect.poll(accepted).toEqual(['pending']);
});
