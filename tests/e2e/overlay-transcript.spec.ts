import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('each audio channel keeps its own partial until finalized', async ({ page }) => {
  await openOverlay(page);
  const bar = page.locator('.overlay-transcript-surface');
  const send = (speaker: string, text: string, final: boolean) =>
    page.evaluate(item => window.overlayTest.emit('onNativeAudioTranscriptBatch', { items: [item] }),
      { speaker, segmentId: speaker, text, final });
  await send('user', 'mic-partial', false);
  await send('interviewer', 'system-partial', false);
  await expect(bar).toContainText('system-partial');
  await expect(bar).toContainText('mic-partial');
  await send('user', 'mic-final', true);
  await expect(bar).toContainText('mic-final');
  await expect(bar).toContainText('system-partial');
  await send('interviewer', 'system-final', true);
  await expect(bar).toContainText('system-final');
  await expect(bar).not.toContainText('partial');
  await page.evaluate(() => window.overlayTest.emit('onNativeAudioTranscriptBatch', {
    items: [{ speaker: 'user', canonicalSegmentId: 'interviewer', canonicalText: 'corrected', final: true }],
  }));
  await expect(bar).toContainText('corrected');
  await expect(bar).not.toContainText('system-final');
});

test('a previous final cannot extinguish the next utterance', async ({ page }) => {
  await page.clock.install();
  await openOverlay(page);
  await page.evaluate(() => window.overlayTest.emit('onNativeAudioTranscriptBatch', {
    items: [{ speaker: 'user', text: 'old', final: true }],
  }));
  await page.clock.fastForward(1000);
  await page.evaluate(() => window.overlayTest.emit('onNativeAudioTranscriptBatch', {
    items: [{ speaker: 'user', text: 'new', final: false }],
  }));
  const indicator = page.locator('.overlay-transcript-surface .animate-pulse');
  await expect(indicator).toBeVisible();
  await page.clock.fastForward(4000);
  await expect(indicator).toBeVisible();
});

test('empty preview clears only the failed channel and leaves no live indicator', async ({ page }) => {
  await openOverlay(page);
  const bar = page.locator('.overlay-transcript-surface');
  const send = (speaker: string, text: string, final = false) =>
    page.evaluate(item => window.overlayTest.emit('onNativeAudioTranscriptBatch', { items: [item] }),
      { speaker, text, final });
  await send('user', 'saved', true);
  await send('user', 'pending');
  await send('interviewer', 'other');
  await expect(bar).toContainText('pending');
  await send('user', '');
  await expect(bar).not.toContainText('pending');
  await expect(bar).toContainText('saved');
  await expect(bar).toContainText('other');
  await send('interviewer', '');
  await expect(bar).not.toContainText('other');
  await expect(bar.locator('.animate-pulse')).toHaveCount(0);
});
