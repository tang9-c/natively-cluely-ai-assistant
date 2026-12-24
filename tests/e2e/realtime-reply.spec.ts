import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('only acknowledges a rendered reply once and removes it on matching retraction', async ({ page }) => {
  await openOverlay(page);
  const key = { sessionGeneration: 'one', version: 2, triggerId: 'a' };
  const reply = '联调在周二。';
  await page.evaluate(({ key, reply }) => {
    window.overlayTest.results.ackRealtimeReply = true;
    window.overlayTest.emit('onRealtimeReply', { type: 'show', card: { ...key, reply, expiresAt: Date.now()+3000 } });
  }, { key, reply });
  await expect(page.getByText(reply)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.overlayTest.calls.filter(([name]) => name === 'ackRealtimeReply')))
    .toEqual([['ackRealtimeReply', key]]);
  await page.evaluate(key => window.overlayTest.emit('onRealtimeReply', { type: 'retract', key }), key);
  await expect(page.getByText(reply)).toHaveCount(0);
});
