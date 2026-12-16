import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test.beforeEach(async ({ page }) => {
  await openOverlay(page);
  await page.evaluate(() => {
    const { results } = window.overlayTest;
    results.generateRecap = new Promise(() => {});
    results.generateClarify = new Promise(resolve => { results.finishClarify = resolve; });
  });
});

test('recap ignores a repeated shortcut while its stream is active', async ({ page }) => {
  await page.getByText('回顾', { exact: true }).click();
  const count = await page.evaluate(() => {
    const { emit, calls } = window.overlayTest;
    emit('onIntelligenceRecapToken', { token: 'first' });
    emit('onGlobalShortcut', { action: 'dynamicAction4' });
    return calls.filter(([key]) => key === 'generateRecap').length;
  });
  expect(count).toBe(1);
});

test('an interrupted clarification cannot clear the loading state of a newer recap', async ({ page }) => {
  await page.getByText('澄清', { exact: true }).click();
  await page.getByText('回顾', { exact: true }).click();
  await page.evaluate(() => {
    const { results, emit } = window.overlayTest;
    emit('onIntelligenceError', { mode: 'clarify', error: 'aborted' });
    emit('onIntelligenceRecapToken', { token: 'pending recap' });
    (results.finishClarify as (result: unknown) => void)({ reason: 'aborted' });
  });
  await expect(page.getByText('pending recap')).toBeVisible();
  const spinner = page.locator('.overlay-subtle-surface .animate-bounce').first();
  await expect(spinner).toBeVisible();
  await page.evaluate(() => window.overlayTest.emit('onIntelligenceRecap', { summary: 'finished' }));
  await expect(spinner).toBeHidden();
});
