import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { LocalWhisperSTT } = require('../../../dist-electron/electron/audio/LocalWhisperSTT.js');
const { decodeSimplifiedChinese } = require('../../../dist-electron/electron/audio/whisper/chineseDecoder.js');

function setup(t, language = 'chinese') {
  const stt = new LocalWhisperSTT('Xenova/whisper-base');
  const worker = Object.assign(new EventEmitter(), {
    postMessage() {},
    terminate() {},
  });
  stt.spawnWorker = () => {
    stt.worker = worker;
    stt.workerReady = true;
    stt.attachWorkerListeners();
  };
  const events = [];
  stt.on('transcript', e => events.push(e));
  stt.setRecognitionLanguage(language);
  stt.start();
  t.after(() => stt.stop());
  return { stt, worker, events };
}

test('Chinese first hypothesis is display-only and can revise even its first character', t => {
  const { stt, events } = setup(t);
  for (const text of ['[music]', '蓝桥', '蓝桥', '兰桥会议', '蓝桥会议开始']) {
    stt.handleStreamingPartial(text);
  }
  assert.deepEqual(events.map(e => e.text), ['蓝桥', '兰桥会议', '蓝桥会议开始']);
  assert.ok(events.every(e => !e.isFinal && e.previewOnly));
});

test('agreement keeps Han boundaries while rolling back a split Latin word', t => {
  const { stt } = setup(t);
  assert.equal(stt.longestCommonPrefix('会议安排周三', '会议安排周四'), '会议安排周');
  assert.equal(stt.longestCommonPrefix('会议Alpha', '会议Alpine'), '会议');
  assert.equal(stt.longestCommonPrefix('blue bridge', 'blue brick'), 'blue ');
});

test('English still needs agreement between passes', t => {
  const { stt, events } = setup(t, 'english-us');
  stt.handleStreamingPartial('the bridge');
  assert.equal(events.length, 0);
  stt.handleStreamingPartial('the bridge opened');
  assert.deepEqual(events.map(e => e.text), ['the bridge']);
  assert.equal(events[0].previewOnly, undefined);
});

test('new speech cancels long idle backoff', t => {
  const { stt } = setup(t);
  stt.streamingNextDelayMs = 12000;
  stt.write(Buffer.alloc(32000, 7));
  assert.equal(stt.streamingNextDelayMs, stt.streamingIntervalBaseMs);
  stt.vad.reset();
});

test('a stale streaming response cannot unlock a newer task', t => {
  const { stt, worker, events } = setup(t);
  stt.streamingTaskInFlight = true;
  stt.streamingTaskId = 's2';
  worker.emit('message', { type: 'partial', taskId: 's1', text: '过期结果' });
  assert.equal(stt.streamingTaskInFlight, true);
  assert.deepEqual(events, []);
  worker.emit('message', { type: 'partial', taskId: 's2', text: '新的预览' });
  assert.equal(stt.streamingTaskInFlight, false);
  assert.equal(events[0].text, '新的预览');
});

for (const mode of ['normal', 'empty', 'overlap']) {
  test('Chinese preview and ordered final: ' + mode, async t => {
    const { stt, worker, events } = setup(t);
    stt.handleStreamingPartial('预览');
    stt.dispatchFinal(new Float32Array(16000));
    if (mode === 'overlap') stt.handleStreamingPartial('下一句');
    worker.emit('message', {
      type: 'result', taskId: stt.finalTaskOrder[0], text: mode === 'empty' ? '' : '定稿',
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(events.filter(e => e.isFinal).length, mode === 'empty' ? 0 : 1);
    assert.equal(events.at(-1).text, mode === 'empty' ? '' : mode === 'overlap' ? '下一句' : '定稿');
    if (mode !== 'normal') assert.equal(events.at(-1).previewOnly, true);
  });
}

test('Chinese decoding preserves prompt budget, excludes context and uses model-specific controls', async () => {
  const audio = new Float32Array(16000);
  const context = Array(224).fill(7);
  const pipe = {
    tokenizer: {
      encode(text, options) {
        assert.equal(options.add_special_tokens, false);
        if (text === '<|startofprev|>') return [100];
        if (text === '<|startoftranscript|><|zh|><|transcribe|><|notimestamps|>') return [101, 102, 103, 104];
        return [5, 6];
      },
      decode(ids, options) {
        assert.deepEqual(ids, [42n]);
        assert.equal(options.skip_special_tokens, true);
        return '输出';
      },
    },
    async processor(samples) {
      assert.equal(samples, audio);
      return { input_features: 'features' };
    },
    model: {
      async generate({ inputs, decoder_input_ids: ids, return_timestamps, temperature }) {
        assert.equal(inputs, 'features');
        assert.equal(temperature, 0);
        assert.equal(return_timestamps, false);
        assert.deepEqual(ids, [100, 5, 6, ...context.slice(0, 222), 101, 102, 103, 104]);
        return { tolist: () => [[...ids.map(BigInt), 42n]] };
      },
    },
  };
  assert.equal(await decodeSimplifiedChinese(pipe, audio, { temperature: 0 }, context), '输出');
});
