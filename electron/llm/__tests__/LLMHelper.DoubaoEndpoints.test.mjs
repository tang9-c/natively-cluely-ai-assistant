import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { LLMHelper } = require('../../../dist-electron/electron/LLMHelper.js');
const oldLite = 'doubao-seed-2-0-lite-260215';
const oldPro = 'doubao-1-5-pro-32k-250115';
const current = 'doubao-seed-2-0-lite-260428';

function fixture() {
  const helper = new LLMHelper();
  const requests = [];
  helper.doubaoClient = { chat: { completions: { create: async body => {
    requests.push(body);
    if (body.stream) return [{ choices: [{ delta: { content: '6831' } }] }];
    return { choices: [{ message: { content: '{"ok":true}' } }] };
  } } } };
  return { helper, requests };
}

test('retired Lite and Pro resolve for selected, explicit and streaming text calls', async () => {
  const { helper, requests } = fixture();
  for (const id of [oldLite, oldPro]) {
    helper.setModel(id);
    assert.equal(helper.getCurrentModel(), current);
    await helper.generateWithDoubao('text', undefined, [], id);
    await helper.streamWithDoubao('text').next();
  }
  assert.deepEqual(requests.map(r => r.model), Array(4).fill(current));
});

test('structured generation targets an active model without an explicit selection', async () => {
  const { helper, requests } = fixture();
  await helper.generateContentStructured('return json', { taskLabel: 'company-research', maxRotations: 1 });
  assert.deepEqual(requests.map(r => r.model), [current]);
  assert.equal(requests[0].thinking.type, 'disabled');
});

test('small structured budgets are reserved for JSON only on the built-in Seed model', async () => {
  const { helper, requests } = fixture();
  for (const id of [oldLite, 'ep-private']) {
    helper.setModel(id);
    await helper.generateContentStructured('return json', {
      providerStrategy: 'selected_model_only', maxOutputTokens: 256,
    });
  }
  assert.equal(requests[0].thinking.type, 'disabled');
  assert.equal(requests[0].max_completion_tokens, 256);
  assert.equal(requests[1].model, 'ep-private');
  assert.equal(requests[1].thinking, undefined);
});
