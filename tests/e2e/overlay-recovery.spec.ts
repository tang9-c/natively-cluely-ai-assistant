import { expect, test } from '@playwright/test';
import { openOverlay } from './overlayHarness';

test('only an interruption after system audio activity reopens a collapsed overlay', async ({ page }) => {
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
  await page.evaluate(async () => {
    window.overlayTest.emit('onAudioCaptureFailed', {
      channel: 'system', state: 'failed', terminal: true, code: 'SYSTEM_AUDIO_UNAVAILABLE', message: '系统音频不可用',
    });
    await new Promise(requestAnimationFrame);
  });
  await expect(shell).toHaveCount(0);
  await page.evaluate(() => window.overlayTest.emit('onAudioCaptureFailed', {
    channel: 'system', state: 'failed', terminal: true, code: 'SYSTEM_AUDIO_INTERRUPTED', message: 'fixture terminal',
  }));
  await expect(page.getByText('fixture terminal', { exact: true })).toBeVisible();
});

test('silence and retries stay quiet, one recovery action follows the system route', async ({ page }) => {
  await openOverlay(page);
  const monitor = page.getByRole('group', { name: '会议音频' });
  await page.evaluate(() => {
    window.overlayTest.results.getMeetingAudioStatus = {
      epoch: 8, state: 'healthy', mic: 0, micSilent: true, system: 0,
      systemInterrupted: false, mismatch: false, canUseSck: false,
    };
    window.overlayTest.results.switchMeetingAudioOutput = true;
  });
  await expect(monitor.locator('meter')).toHaveCount(2);
  await expect(monitor).toHaveText('麦克风系统音频');
  await page.evaluate(() => {
    const { results, emit } = window.overlayTest;
    Object.assign(results.getMeetingAudioStatus as object, { state: 'recovering', mic: 0.25 });
    emit('onAudioCaptureFailed', { channel: 'system', state: 'recovering' });
  });
  await expect(monitor.locator('meter').first()).toHaveAttribute('value', '0.5');
  await expect(monitor).toHaveText('麦克风系统音频');
  await page.evaluate(() => {
    const { results, emit } = window.overlayTest;
    Object.assign(results.getMeetingAudioStatus as object, { state: 'failed', canUseSck: true, mismatch: true });
    emit('onAudioCaptureFailed', { channel: 'system', state: 'failed', terminal: true,
      code: 'SYSTEM_AUDIO_UNAVAILABLE', message: '系统音频不可用' });
  });
  await expect(monitor.getByRole('status')).toHaveText('系统音频不可用');
  await expect(monitor.getByRole('button')).toHaveText('本场改用系统默认输出');
  await monitor.getByRole('button').click();
  await page.evaluate(() => {
    const { results, emit } = window.overlayTest;
    Object.assign(results.getMeetingAudioStatus as object, { mismatch: false, systemInterrupted: true });
    emit('onAudioCaptureFailed', { channel: 'system', state: 'failed', terminal: true,
      code: 'SYSTEM_AUDIO_INTERRUPTED', message: '系统音频已中断，可能漏录对方发言' });
  });
  await expect(monitor.getByRole('alert')).toHaveText('系统音频已中断，可能漏录对方发言');
  await expect(monitor.getByRole('button')).toHaveText('本场改用全局系统音频');
  await monitor.getByRole('button').click();
  expect(await page.evaluate(() => window.overlayTest.calls.filter(([key]) => key === 'switchMeetingAudioOutput')))
    .toEqual([['switchMeetingAudioOutput', 8, 'default'], ['switchMeetingAudioOutput', 8, 'sck']]);
  await page.evaluate(() => {
    const { results, emit } = window.overlayTest;
    Object.assign(results.getMeetingAudioStatus as object, { state: 'healthy', system: 0.25, canUseSck: false });
    emit('onAudioCaptureFailed', { channel: 'system', state: 'healthy' });
  });
  await expect(monitor.locator('meter').last()).toHaveAttribute('value', '0.5');
  await expect(monitor).toHaveText('麦克风系统音频');
});

test('a silent switch never claims success, and a new meeting discards the previous failure', async ({ page }) => {
  await openOverlay(page);
  const monitor = page.getByRole('group', { name: '会议音频' });
  const signal = (value: string) => page.evaluate(signal => {
    window.overlayTest.results.getMeetingAudioStatus = {
      epoch: 31, state: 'healthy', mic: 0, system: signal === 'active' ? 0.25 : 0,
      signal, micFailed: false, mismatch: false, canUseSck: false,
    };
  }, value);
  await signal('checking');
  await expect(monitor).toContainText('等待系统声音确认恢复');
  await signal('unverified');
  await expect(monitor.getByRole('status')).toContainText('仍未检测到系统声音');
  await expect(monitor.getByRole('button')).toHaveText('检查音频设置');
  await signal('active');
  await expect(monitor).toHaveText('麦克风系统音频');
  await page.evaluate(() => {
    const { emit } = window.overlayTest;
    emit('onMeetingStateChanged', { isActive: true, epoch: 31 });
    emit('onAudioCaptureFailed', { channel: 'mic', terminal: true, message: '麦克风测试故障' });
    emit('onAudioCaptureFailed', { channel: 'system', terminal: true, message: '系统测试故障' });
    emit('onMeetingStateChanged', { isActive: true, epoch: 31 });
  });
  await expect(page.getByText('麦克风和系统音频均不可用')).toHaveCount(1);
  await page.evaluate(() => window.overlayTest.emit('onAudioCaptureFailed', { channel: 'mic', state: 'healthy' }));
  await expect(monitor).toContainText('系统测试故障');
  await page.evaluate(() => window.overlayTest.emit('onMeetingStateChanged', { isActive: true, epoch: 33 }));
  await expect(monitor).toHaveText('麦克风系统音频');
});
