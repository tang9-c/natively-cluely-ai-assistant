import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { LLMHelper } = require('../../../dist-electron/electron/LLMHelper.js');
const { IntelligenceEngine } = require('../../../dist-electron/electron/IntelligenceEngine.js');
const { SessionTracker } = require('../../../dist-electron/electron/SessionTracker.js');
const oldLite = 'doubao-seed-2-0-lite-260215';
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

test('meeting answer sends the original screenshot after preanalysis and retains a four-digit answer', async t => {
  const { helper, requests } = fixture();
  helper.setModel(oldLite);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doubao-meeting-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'screen.png');
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  fs.writeFileSync(file, bytes);
  await helper.runVisionRequest('doubao', 'describe', 'system', file);
  const session = new SessionTracker();
  const engine = new IntelligenceEngine(helper, session);
  const question = '请读出屏幕数字';
  session.addTranscript({ speaker: 'interviewer', text: question, timestamp: Date.now(), final: true });
  let trace;
  const answer = await engine.runWhatShouldISay(question, 0.8, [file], {
    skipCooldown: true, persist: false, screenContext: { extractedText: 'a number', timestamp: Date.now() },
    traceSink: value => { trace = value; },
  });
  assert.equal(answer, '6831');
  assert.equal(trace.status, 'generated');
  assert.equal(trace.contextUsed.screenContext, true);
  const pictures = requests.filter(r => Array.isArray(r.messages.at(-1).content));
  assert.deepEqual(pictures.map(r => [r.model, Boolean(r.stream)]), [[current, false], [current, true]]);
  assert.equal(pictures[1].messages.at(-1).content[1].image_url.url, 'data:image/png;base64,' + bytes.toString('base64'));
});

test('custom endpoints and unknown models are not upgraded or granted image support', () => {
  const { helper } = fixture();
  for (const id of ['ep-private', 'volc.custom', 'doubao-unknown']) {
    helper.setModel(id);
    assert.equal(helper.getDoubaoVisionModel(), id);
    assert.equal(helper.getCapabilities().supportsImages, false);
  }
});
