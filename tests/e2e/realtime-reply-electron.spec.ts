import { expect, test } from './fixtures';

type ReplyFixture = typeof globalThis & {
  r2CardFixture: {
    send(id: string): void;
    receipts(): string[];
  };
};

for (const theme of ['default', 'liquid-glass'] as const) {
  test(`R2 acknowledges a readable card and drops an expired covered card in the ${theme} overlay`, async ({ page, electronApp }) => {
    await page.evaluate(theme => localStorage.setItem('natively_meeting_interface_theme', theme), theme);
    await electronApp.evaluate(({ app }) => {
      const require = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/r2-card-fixture.cjs');
      const state = require(app.getAppPath() + '/dist-electron/electron/main.js').AppState.getInstance();
      const provider = state.processingHelper.getLLMHelper();
      const manager = state.getIntelligenceManager();
      process.env.CUEUP_R2_ISOLATED = '1';
      provider.setModel('natively');
      provider.generateContentStructured = async (_prompt: string, options: {canSend(): boolean; claimDispatch(): boolean}) => {
        if (!options.canSend() || !options.claimDispatch()) throw new Error('Synthetic R2 request blocked');
        return '{"shouldRespond":true,"evidence":"insufficient","reply":"联调日期需要确认。","sourceIds":[]}';
      };
      (globalThis as ReplyFixture).r2CardFixture = {
        send: id => manager.handleTranscript({
          speaker: 'interviewer', speakerId: id, final: true, text: `请确认联调日期 ${id}？`, timestamp: Date.now(), segmentId: id,
        }),
        receipts: () => manager.session.getFullUsage('history')
          .filter((item: {metadata?: {source?: string}}) => item.metadata?.source === 'realtime_reply')
          .map((item: {metadata: {segmentId: string}}) => item.metadata.segmentId),
      };
    });

    expect(await page.evaluate(() => window.electronAPI.startMeeting())).toMatchObject({ success: true });
    await expect.poll(() => electronApp.windows().some(window => window.url().includes('window=overlay'))).toBe(true);
    const overlay = electronApp.windows().find(window => window.url().includes('window=overlay'))!;
    await expect(overlay.getByText('该说什么？', { exact: true })).toBeVisible();
    await expect(overlay.locator('[data-interface-theme="liquid-glass"]')).toHaveCount(theme === 'liquid-glass' ? 1 : 0);

    const receiptIds = () => electronApp.evaluate(() => (globalThis as ReplyFixture).r2CardFixture.receipts());
    const card = overlay.getByRole('status').filter({ hasText: '联调日期需要确认。' });
    await electronApp.evaluate(() => (globalThis as ReplyFixture).r2CardFixture.send('readable'));
    await expect(card).toBeVisible();
    await expect.poll(receiptIds).toEqual(['readable']);
    await overlay.evaluate(() => window.electronAPI.resetIntelligence());
    await expect(card).toHaveCount(0);

    // A painted layer must block the receipt even if it lets pointer events through.
    const cover = await overlay.evaluateHandle(() => {
      const node = document.createElement('div');
      node.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:black;pointer-events:none';
      document.body.appendChild(node);
      return node;
    });
    await electronApp.evaluate(() => (globalThis as ReplyFixture).r2CardFixture.send('covered'));
    await expect(card).toBeVisible();
    await expect(card).toHaveCount(0);
    await cover.evaluate(node => node.remove());
    expect(await receiptIds()).toEqual(['readable']);
  });
}
