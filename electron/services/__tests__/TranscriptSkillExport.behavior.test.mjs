import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const servicePath = path.resolve(
  __dirname,
  '../../../dist-electron/electron/services/TranscriptSkillExportService.js',
);

// Exercise the real skill loader and file writer without touching user data.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-export-'));
const electronId = require.resolve('electron');
const previous = require.cache[electronId];
require.cache[electronId] = { loaded: true, exports: { app: {
  isReady: () => true, getPath: () => sandbox, getAppPath: () => path.resolve(__dirname, '../../..'),
} } };
after(() => {
  if (previous) require.cache[electronId] = previous;
  else delete require.cache[electronId];
  fs.rmSync(sandbox, { recursive: true, force: true });
});

function loadService() {
  delete require.cache[servicePath];
  return require(servicePath);
}

const activeSkill = {
  id: 'meeting-summary',
  name: '会议总结',
  promptBlock: '提取结论和行动项。',
};

test('transcript skill token estimate is CJK-aware', () => {
  const { estimateTranscriptSkillTokens } = loadService();

  assert.equal(estimateTranscriptSkillTokens(''), 0);
  assert.equal(estimateTranscriptSkillTokens('中文ab cd'), 4);
  assert.equal(estimateTranscriptSkillTokens('abcdefgh'), 2);
});

test('transcript chunks preserve content and only hard-split oversized lines', () => {
  const { estimateTranscriptSkillTokens, splitTranscriptForSkill } = loadService();
  const ordinary = '甲乙\nabcde\n';
  const ordinaryChunks = splitTranscriptForSkill(ordinary, 3);

  assert.deepEqual(ordinaryChunks, ['甲乙\n', 'abcde\n']);
  assert.equal(ordinaryChunks.join(''), ordinary);

  const oversized = `${'中'.repeat(7)}\nnext`;
  const oversizedChunks = splitTranscriptForSkill(oversized, 3);
  assert.equal(oversizedChunks.join(''), oversized);
  assert.ok(oversizedChunks.length > 2);
  assert.ok(oversizedChunks.every(chunk => estimateTranscriptSkillTokens(chunk) <= 3));
  assert.deepEqual(splitTranscriptForSkill('', 3), []);
});

test('short transcript uses one direct request with the complete transcript', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const calls = [];
  const transcriptMarkdown = '中'.repeat(12_000);
  const llmHelper = {
    async chatWithGemini(...args) {
      calls.push(args);
      return '# 结果';
    },
  };

  const result = await generateTranscriptSkillContent({ transcriptMarkdown, activeSkill, llmHelper });

  assert.equal(result, '# 结果');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], transcriptMarkdown);
  assert.equal(calls[0][5].maxOutputTokens, 6_144);
  assert.equal(calls[0][5].totalTimeoutMs, 120_000);
  assert.ok(calls[0][5].abortSignal instanceof AbortSignal);
  assert.equal('qcloudThinking' in calls[0][5], false);
  assert.equal('qcloudReasoningEffort' in calls[0][5], false);
});

test('short transcript propagates provider failures instead of converting them to empty response', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const providerError = new Error('QCLOUD skill request failed: rate_limit');
  const llmHelper = {
    async chatWithGemini() {
      throw providerError;
    },
  };

  await assert.rejects(
    generateTranscriptSkillContent({ transcriptMarkdown: '有效转录', activeSkill, llmHelper }),
    error => error === providerError,
  );
});

test('long transcript maps with concurrency two and reduces ordered intermediate output', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const transcriptMarkdown = '中'.repeat(12_001);
  const calls = [];
  let activeMaps = 0;
  let maxActiveMaps = 0;
  let mapSequence = 0;
  const llmHelper = {
    async chatWithGemini(...args) {
      const options = args[5];
      const record = { args, sequence: calls.length };
      calls.push(record);
      if (options.maxOutputTokens === 800) {
        const sequence = mapSequence++;
        activeMaps += 1;
        maxActiveMaps = Math.max(maxActiveMaps, activeMaps);
        await new Promise(resolve => setTimeout(resolve, sequence === 0 ? 15 : 5));
        activeMaps -= 1;
        return `summary-${sequence}`;
      }
      return '# 最终结果';
    },
  };

  const result = await generateTranscriptSkillContent({ transcriptMarkdown, activeSkill, llmHelper });
  const mapCalls = calls.filter(call => call.args[5].maxOutputTokens === 800);
  const reduceCalls = calls.filter(call => call.args[5].qcloudReasoningEffort === 'minimal');

  assert.equal(result, '# 最终结果');
  assert.equal(mapCalls.length, 2);
  assert.equal(reduceCalls.length, 1);
  assert.equal(maxActiveMaps, 2);
  assert.equal(mapCalls.map(call => call.args[2]).join(''), transcriptMarkdown);
  for (const call of mapCalls) {
    assert.deepEqual(call.args[5].qcloudThinking, { type: 'disabled' });
    assert.equal('qcloudReasoningEffort' in call.args[5], false);
    assert.equal(call.args[5].totalTimeoutMs, 120_000);
  }

  const reduceContext = reduceCalls[0].args[2];
  assert.ok(reduceContext.indexOf('summary-0') < reduceContext.indexOf('summary-1'));
  assert.equal(reduceContext.includes(transcriptMarkdown), false);
  assert.equal(reduceCalls[0].args[5].maxOutputTokens, 6_144);
  assert.deepEqual(reduceCalls[0].args[5].qcloudThinking, { type: 'enabled' });

  const signals = calls.map(call => call.args[5].abortSignal);
  assert.equal(new Set(signals).size, calls.length);
});

test('long transcript does not reduce when a map request fails', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const calls = [];
  const llmHelper = {
    async chatWithGemini(...args) {
      calls.push(args);
      if (args[5].maxOutputTokens === 800) throw new Error('map failed');
      return 'unexpected reduce';
    },
  };

  await assert.rejects(
    generateTranscriptSkillContent({
      transcriptMarkdown: '中'.repeat(12_001),
      activeSkill,
      llmHelper,
    }),
    /map failed/,
  );
  assert.equal(calls.some(call => call[5].qcloudReasoningEffort === 'minimal'), false);
});

test('long transcript does not reduce an LLM failure fallback from a map request', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const calls = [];
  const llmHelper = {
    async chatWithGemini(...args) {
      calls.push(args);
      if (args[5].maxOutputTokens === 800) return 'AI 服务未返回有效内容，请稍后重试。';
      return 'unexpected reduce';
    },
  };

  await assert.rejects(
    generateTranscriptSkillContent({
      transcriptMarkdown: '中'.repeat(12_001),
      activeSkill,
      llmHelper,
    }),
    error => error?.code === 'invalid_response'
      && error?.userMessage === 'AI 服务未返回有效内容，请稍后重试。',
  );
  assert.equal(calls.some(call => call[5].qcloudReasoningEffort === 'minimal'), false);
});

const cleanup = { id: 'meeting-cleanup', name: 'meeting-cleanup', promptBlock: '保留时间戳和完整会议记录。' };
const summary = '# 会议摘要\n## 会议主题\n测试\n## 会议时间\n未提供\n## 参会人\n甲\n## 会议主要内容总结\n测试\n## 会议待办列表\n无明确待办';

test('cleanup assembles every turn locally even across the direct and output limits', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const lines = Array.from({ length: 800 }, (_, i) => `[00:01] 甲: 编号${i}，今天讨论明天的测试安排和发布计划。`);
  const calls = [];
  const llmHelper = { async chatWithGemini(message, _, context) {
    if (message.includes('合并摘要')) return summary;
    calls.push(context);
    if (calls.length === 1) await new Promise(resolve => setTimeout(resolve, 15));
    return summary + '\n# 完整会议记录\n';
  } };
  const result = await generateTranscriptSkillContent({ activeSkill: cleanup, transcriptMarkdown: lines.join('\n'), llmHelper });
  assert.ok(calls.length > 2);
  assert.equal(result, summary + '\n\n# 完整会议记录\n\n' + lines.join('\n'));
});

test('cleanup applies only unambiguous corrections and preserves speaker, time and literal error text', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const text = '[00:01] 甲: 侧试\n[00:02] 乙: 原文 Authentication failed\n[00:03] 甲: 不改\n[00:04] 乙: 编号0001，周五确认';
  const result = await generateTranscriptSkillContent({ activeSkill: cleanup, transcriptMarkdown: text,
    llmHelper: { async chatWithGemini() { return summary + '\n# 完整会议记录\n1|测试\n3|冲突\n3|重复\n4|周五确认\n5|虚构'; } } });
  assert.equal(result, summary + '\n\n# 完整会议记录\n\n' + text.replace('侧试', '测试'));
});

test('cleanup rejects an empty or broken response instead of saving a partial export', async () => {
  const { generateTranscriptSkillContent } = loadService();
  for (const value of ['', 'Authentication failed', '# 会议摘要\n半截']) {
    await assert.rejects(generateTranscriptSkillContent({ activeSkill: cleanup, transcriptMarkdown: '测试',
      llmHelper: { async chatWithGemini() { return value; } } }), { code: 'invalid_response' });
  }
});

test('transcript deadline aborts the call and retains the typed timeout', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const original = globalThis.setTimeout;
  let signal;
  try {
    globalThis.setTimeout = (fn, ms, ...args) => original(fn, ms === 120000 ? 1 : ms, ...args);
    await assert.rejects(generateTranscriptSkillContent({ activeSkill, transcriptMarkdown: '超时',
      llmHelper: { chatWithGemini(...args) { signal = args[5].abortSignal; return new Promise(() => {}); } } }),
      { code: 'timeout' });
    assert.equal(signal.aborted, true);
  } finally { globalThis.setTimeout = original; }
});


test('same-minute exports keep separate files, including literal AI errors in the meeting', async () => {
  const { runTranscriptSkillExport } = loadService();
  const llm = { async chatWithGemini() { return summary + '\n# 完整会议记录'; } };
  const exportOne = transcriptMarkdown => runTranscriptSkillExport({ skillId: cleanup.id, transcriptMarkdown }, llm);
  const [a, b] = await Promise.all([exportOne('甲: Authentication failed'), exportOne('乙: 第二场')]);
  assert.equal(a.success, true);
  assert.equal(b.success, true);
  assert.notEqual(a.filePath, b.filePath);
  assert.match(fs.readFileSync(a.filePath, 'utf8'), /甲: Authentication failed/);
  assert.match(fs.readFileSync(b.filePath, 'utf8'), /乙: 第二场/);
});

test('cleanup preserves oversized utterances and does not export a failed middle chunk', async () => {
  const { runTranscriptSkillExport } = loadService();
  const input = { skillId: cleanup.id, transcriptMarkdown: '[00:01] 甲: ' + '测试'.repeat(4000) + '尾声' };
  const good = summary + '\n# 完整会议记录';
  const result = await runTranscriptSkillExport(input, { async chatWithGemini() { return good; } });
  assert.ok(fs.readFileSync(result.filePath, 'utf8').endsWith(input.transcriptMarkdown + '\n'));
  const before = fs.readdirSync(sandbox);
  let calls = 0;
  await assert.rejects(runTranscriptSkillExport(input, { async chatWithGemini() {
    if (++calls === 2) throw new Error('QCLOUD API 429: rate limit exceeded');
    return good;
  } }), { code: 'rate_limit' });
  assert.deepEqual(fs.readdirSync(sandbox), before);
});

test('long reviews carry original quotes to final synthesis and request skill-specific evidence', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const transcriptMarkdown = '甲'.repeat(11999) + '\n[12:30:23] 乙: 我只承诺周五报价。';
  for (const [id, rule] of [['interview-evaluation', '逐题'], ['interview-review-software-engineer', '逐题'],
    ['interview-review-b2b-sales', '逐题'], ['interview-review-enterprise-consultant', '逐题'],
    ['interview-review-enterprise-project-manager', '逐题'], ['interview-review-product-manager', '逐题'],
    ['sales-qc-review', '原话'], ['fde-qc-review', '原话'], ['meeting-accountability', '责任人'], ['customer-recap', '次数']]) {
    const calls = [];
    await generateTranscriptSkillContent({ activeSkill: { ...activeSkill, id }, transcriptMarkdown,
      llmHelper: { async chatWithGemini(...args) { calls.push(args); return '片段提要'; } } });
    assert.equal(calls.length, 3);
    assert.ok(calls[0][0].includes(rule), id);
    assert.ok(calls[2][2].includes(transcriptMarkdown), id);
    assert.ok(calls.every(args => args[5].transcriptOnly));
  }
});

test('humanizing preserves unedited turns and numbers across chunk boundaries', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const text = '[09:00:01] 甲: 进行讨论\n[09:00:02] 乙: 编号123\n' + '不修改。\n'.repeat(3200) + '末句';
  let calls = 0;
  const result = await generateTranscriptSkillContent({ activeSkill: { ...activeSkill, id: 'humanize-ai-text' },
    transcriptMarkdown: text, llmHelper: { async chatWithGemini() {
      return ++calls === 1 ? '1|讨论\n2|编号999' : 'NO_CHANGES';
    } } });
  assert.ok(calls > 2);
  assert.equal(result, text.replace('进行讨论', '讨论'));
});

test('very long reviews retain quoted source turns from early and late chunks', async () => {
  const { generateTranscriptSkillContent } = loadService();
  const transcriptMarkdown = '[09:00:01] 甲: 原文开头\n' + '无关说明。\n'.repeat(45000) + '[11:55:05] 乙: 原文结尾';
  let final;
  await generateTranscriptSkillContent({ activeSkill: { ...activeSkill, id: 'customer-recap' }, transcriptMarkdown,
    llmHelper: { async chatWithGemini(message, _, context, a, b, options) {
      if (options.qcloudReasoningEffort) final = context;
      return '引用 09:00:01 和 11:55:05';
    } } });
  assert.match(final, /原文开头[\s\S]*原文结尾/);
  assert.ok(!final.includes('无关说明'));
});

test('label-only legacy transcript does not invoke a provider', async () => {
  const { runTranscriptSkillExport } = loadService();
  const result = await runTranscriptSkillExport({ skillId: 'customer-recap',
    transcriptMarkdown: '[09:01:01] 身份未确认:  \n[09:02] 甲: ' }, { chatWithGemini: assert.fail });
  assert.equal(result.success, false);
  assert.match(result.error, /没有可用/);
});
