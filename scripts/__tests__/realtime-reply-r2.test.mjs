import assert from 'node:assert/strict';
import test from 'node:test';

import { suggestReply } from '../realtime-reply-r2.mts';

const request = {
  mode: 'Sales', history: ['冷库周一收货。'], text: '一次送来这么多，小冷库根本塞不下。',
  thirdParties: ['张经理'], signal: new AbortController().signal,
};
const answer = { shouldRespond: true, evidence: 'insufficient', reply: '冷库一次最多能收多少箱？', sourceIds: [] };
function provider(generate) {
  return { isLocalOnly: () => false, getCurrentModelExecutionKind: () => 'cloud',
    generateContentStructured: generate };
}
const run = (patch, input = request) => suggestReply(provider(async () => JSON.stringify({ ...answer, ...patch })), input);

test('confirmed third party and verified self skip generation; handoff and unknown names survive', async () => {
  let calls = 0;
  const llm = provider(async () => { calls++; return JSON.stringify(answer); });
  for (const text of ['“怎么收费？”这是客户的原话。', '张经理，核一下库存。', '张经理，你们查过库存吗？']) {
    assert.equal(await suggestReply(llm, { ...request, text }), null);
  }
  await suggestReply(llm, { ...request, speakerIdentityCorrection: { source: 'user', identity: 'me', correctedAt: 1 } });
  assert.equal(calls, 0);
  for (const text of ['“怎么收费？”这是客户的原话。你们怎么答？', '张经理先等等，供应商请回答。', '张经理，先等等。请你们确认库存？', '王工，请确认库存。']) {
    await suggestReply(llm, { ...request, text });
  }
  assert.equal(calls, 4);
});

test('concern question survives either evidence label; no metadata or history beyond the window sent', async () => {
  for (const evidence of ['insufficient', 'not_required']) {
    assert.equal((await run({ evidence })).reply, answer.reply);
  }
  assert.equal((await run({ sourceIds: ['q'] })).reply, answer.reply);
  assert.equal(await run({ evidence: 'confirmed', sourceIds: ['q'] }), null);
  let calls = 0;
  const llm = provider(async (prompt, opts) => {
    calls++;
    assert.equal(opts.providerStrategy, 'selected_model_only');
    assert.deepEqual(opts.dataScopes, ['transcript']);
    assert.equal(opts.abortSignal, request.signal);
    assert.doesNotMatch(prompt, /SECRET|张经理/);
    assert.match(prompt, /容量/);
    return JSON.stringify(answer);
  });
  await suggestReply(llm, { ...request, history: ['SECRET', '1', '2', '3', '4', '5', '6'] });
  assert.equal(calls, 1);
});

test('rejects promises, offers to act, malformed replies and invented references', async () => {
  for (const reply of ['需要我方与采购沟通吗？', '我来帮您核实。', '这个我会跟进。', '需要我们协调时间吗？', '是否可以为您提供工具？',
    '可以保证一小时修复。', '我们保证明天到。', '我方可以免费换新。', '冷库最多放多少？我们随后反馈。']) {
    assert.equal(await run({ reply }), null, reply);
  }
  for (const patch of [{ shouldRespond: false }, { evidence: 'confirmed' }, { evidence: 'other' },
    { sourceIds: ['s2'] }, { sourceIds: ['s1','s1'] }, { sourceIds: null }, { reply: '' }]) {
    assert.equal(await run(patch), null);
  }
  assert.equal((await run({ evidence: 'confirmed', reply: request.history[0], sourceIds: ['s1'] })).reply, request.history[0]);
});

test('no second attempt on invalid JSON or failure, no stale or local-only results', async () => {
  for (const raw of ['hello', 'null', '"hello"', '{}', 'error']) {
    let calls = 0;
    assert.equal(await suggestReply(provider(async () => {
      calls++;
      if (raw === 'error') throw new Error();
      return raw;
    }), request), null);
    assert.equal(calls, 1);
  }
  const controller = new AbortController();
  let calls = 0;
  const llm = provider(async () => { calls++; controller.abort(); return JSON.stringify(answer); });
  const input = { ...request, signal: controller.signal };
  assert.equal(await suggestReply(llm, input), null);
  await suggestReply(llm, input);
  await suggestReply({ ...llm, isLocalOnly: () => true }, request);
  await suggestReply({ ...llm, getCurrentModelExecutionKind: () => 'external' }, request);
  await suggestReply(llm, { ...request, text: '长'.repeat(5000) });
  assert.equal(calls, 1);
});
