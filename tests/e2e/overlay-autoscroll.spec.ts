import { expect, test } from './fixtures';

test('meeting auto-scroll follows each streamed batch and respects the live setting', async ({ electronApp, page }) => {
  await page.locator('button[aria-label="启动会议"]').first().click();
  const findOverlay = () => electronApp.windows().find(win => win.url().includes('window=overlay'));
  await expect.poll(() => Boolean(findOverlay())).toBe(true);
  const overlay = findOverlay()!;
  const windowHandle = await electronApp.browserWindow(overlay);
  await expect.poll(() => windowHandle.evaluate(win => win.isVisible())).toBe(true);
  await expect(overlay.getByText('该说什么？', { exact: true })).toBeVisible();

  const setAutoScroll = (enabled: boolean) => overlay.evaluate(value => {
    localStorage.setItem('natively_auto_scroll', String(value));
    window.dispatchEvent(new Event('storage'));
  }, enabled);
  const messages = overlay.locator('.overflow-y-auto').filter({ hasText: '第1段' }).last();
  const gap = () => messages.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  const send = async (index: number) => {
    await windowHandle.evaluate((win, i) => {
      win.webContents.send('intelligence-recap-token', { token: '会议讨论内容。'.repeat(500) + '**第' + i + '段**\n\n' });
    }, index);
    await expect(messages.locator('strong').filter({ hasText: `第${index}段` })).toBeAttached();
  };

  await setAutoScroll(true);
  for (let i = 1; i <= 6; i++) {
    await send(i);
    await expect.poll(gap).toBeLessThanOrEqual(1);
    for (const name of ['CueUp', '隐藏', '结束会议']) {
      await expect(overlay.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
  }

  await setAutoScroll(false);
  await messages.evaluate(el => { el.scrollTop = 100; });
  await send(7);
  await expect.poll(() => messages.evaluate(el => el.scrollTop)).toBe(100);
  await setAutoScroll(true);
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await send(8);
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await windowHandle.evaluate(win => {
    win.webContents.send('intelligence-recap', { summary: '第1段' + '完整回顾。'.repeat(6000) + '回顾结束' });
  });
  await expect(messages).toContainText('回顾结束');
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await overlay.getByRole('button', { name: '结束会议' }).click();
  await expect.poll(() => page.evaluate(() => window.electronAPI.getMeetingActive())).toBe(false);
});
