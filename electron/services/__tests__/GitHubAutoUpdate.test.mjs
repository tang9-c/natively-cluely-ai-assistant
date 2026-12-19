import assert from 'node:assert/strict';
import test from 'node:test';
import { CueUpGitHubProvider } from '../../../dist-electron/electron/update/CueUpGitHubProvider.js';
import { ReleaseNotesManager } from '../../../dist-electron/electron/update/ReleaseNotesManager.js';

const repo = 'tang9-c/natively-cluely-ai-assistant';
const downloads = `https://github.com/${repo}/releases/download`;
const tag = 'v2.7.32-sha-246a183';
const installer = new URL(`${downloads}/${tag}/CueUp-Setup-2.7.32.exe`);
const previous = {
  tag_name: 'v2.7.31-sha-4ddbdf7',
  assets: [{ name: 'CueUp-Setup-2.7.31.exe.blockmap', state: 'uploaded' }],
};

test('Windows uses the actual published tag and matching blockmap for the previous installer', async () => {
  const provider = new CueUpGitHubProvider({}, {}, { platform: 'win32' });
  provider.httpRequest = async url => {
    assert.equal(url.origin + url.pathname, `https://api.github.com/repos/${repo}/releases`);
    return JSON.stringify([
      { ...previous, tag_name: 'v2.7.310-sha-1234567' },
      { ...previous, tag_name: 'v2.7.31-sha-1234567', draft: true },
      { ...previous, tag_name: 'v2.7.31-sha-1234567', prerelease: true },
      { ...previous, tag_name: 'v2.7.31-sha-1234567', assets: [] },
      previous,
    ]);
  };
  const [oldMap, newMap] = await provider.getBlockMapFiles(installer, '2.7.31', '2.7.32');
  assert.equal(oldMap.href, `${downloads}/${previous.tag_name}/CueUp-Setup-2.7.31.exe.blockmap`);
  assert.equal(newMap.href, installer.href + '.blockmap');
});

test('missing old blockmap signals full installer fallback without guessing a SHA', async () => {
  const provider = new CueUpGitHubProvider({}, {}, { platform: 'win32' });
  provider.httpRequest = async () => '[]';
  await assert.rejects(provider.getBlockMapFiles(installer, '2.7.31', '2.7.32'), /No published blockmap/);
});

test('ordinary version tags keep the standard updater behavior without a release lookup', async () => {
  const provider = new CueUpGitHubProvider({}, {}, { platform: 'win32' });
  provider.httpRequest = () => assert.fail('unexpected release lookup');
  const url = new URL(installer.href.replace(tag, 'v2.7.32'));
  const [oldMap] = await provider.getBlockMapFiles(url, '2.7.31', '2.7.32');
  assert.equal(oldMap.href, `${downloads}/v2.7.31/CueUp-Setup-2.7.31.exe.blockmap`);
});

test('Windows requests notes by the full tag, even after a previous check', async t => {
  const manager = ReleaseNotesManager.getInstance();
  const request = t.mock.method(manager, 'makeRequest', async () => JSON.stringify({ tag_name: tag }));
  for (let n = 0; n < 2; n++) {
    const notes = await manager.fetchUpdateNotes({ version: '2.7.32', tag });
    assert.equal(notes.version, tag);
    assert.equal(request.mock.calls[n].arguments[0], `https://api.github.com/repos/${repo}/releases/tags/${tag}`);
  }
});

test('tagless updates accept latest only when its version matches', async t => {
  const manager = ReleaseNotesManager.getInstance();
  const request = t.mock.method(manager, 'makeRequest', async () => JSON.stringify({ tag_name: tag }));
  assert.equal(await manager.fetchUpdateNotes({ version: '2.7.31', tag }), null);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await manager.fetchUpdateNotes({ version: '2.7.31' }), null);
  assert.equal(request.mock.calls[0].arguments[0], `https://api.github.com/repos/${repo}/releases/latest`);
  assert.equal((await manager.fetchUpdateNotes({ version: '2.7.32' })).version, tag);
});

test('Chinese notes retain introduction, table rows, billing notice and bullets without installation links', () => {
  const body = [
    '中文摘要', '', '## 实时字幕', '实时预览。', '| 渠道 | 说明 |', '| --- | --- |',
    '| 豆包 AUC | 使用 SAUC |', '| 本地 Whisper | 中文预览 |', '**请注意**，单独计费。',
    '## 截图问答与会中辅助', '- 连续换图', '## 下载安装', '| 平台 | 下载 |', '| --- | --- |',
    '| macOS | [安装包](https://example.test) |',
  ].join('\r\n');
  const parsed = ReleaseNotesManager.getInstance().parseReleaseNotes(body, tag, '', []);
  assert.equal(parsed.summary, '中文摘要');
  assert.deepEqual(parsed.sections, [
    { title: '实时字幕', items: ['实时预览。', '豆包 AUC：使用 SAUC', '本地 Whisper：中文预览', '请注意，单独计费。'] },
    { title: '截图问答与会中辅助', items: ['连续换图'] },
  ]);
  assert.equal(parsed.fullBody, body);
});
