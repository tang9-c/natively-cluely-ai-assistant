import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('only acknowledges a rendered reply once and removes it on matching retraction', async ({ page }) => {
  await openOverlay(page);
  const key = { sessionGeneration: 'one', version: 2, triggerId: 'a' };
  const reply = '联调在周二。';
  await page.evaluate(({ key, reply }) => {
    window.overlayTest.results.ackRealtimeReply = true;
    window.overlayTest.results.readRealtimeReply = { ...key, reply, expiresAt: Date.now()+3000 };
    window.overlayTest.emit('onRealtimeReply', { type: 'show', key });
  }, { key, reply });
  await expect(page.getByText(reply)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.overlayTest.calls.filter(([name]) => name === 'ackRealtimeReply')))
    .toEqual([['ackRealtimeReply', key]]);
  await page.evaluate(key => window.overlayTest.emit('onRealtimeReply', { type: 'retract', key }), key);
  await expect(page.getByText(reply)).toHaveCount(0);
});

test('no display or receipt if revoked before read or reset before paint', async ({page}) => {
  await openOverlay(page);
  await page.evaluate(() => {
    const key = {sessionGeneration:'old', triggerId:'x', version:1};
    window.overlayTest.results.readRealtimeReply = null;
    window.overlayTest.emit('onRealtimeReply', {type:'show',key});
    const next = {...key,version:2};
    window.overlayTest.results.readRealtimeReply = {...next,reply:'过期建议',expiresAt:Date.now()+3000};
    window.overlayTest.emit('onRealtimeReply', {type:'show',key:next});
    window.overlayTest.emit('onSessionReset', {});
  });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText('过期建议')).toHaveCount(0);
  expect(await page.evaluate(() => window.overlayTest.calls.some(([n])=>n==='ackRealtimeReply'))).toBe(false);
});
