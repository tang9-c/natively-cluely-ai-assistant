import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../../dist-electron/electron/audio/sensevoice/LocalSenseVoiceSTT.js');

async function loadLocalSenseVoiceSTT() {
  return import(pathToFileURL(modulePath).href);
}

function loudPcm(bytes = 12000) {
  const buffer = Buffer.alloc(bytes);
  for (let offset = 0; offset < buffer.length; offset += 2) {
    buffer.writeInt16LE(1200, offset);
  }
  return buffer;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class FakeSenseVoiceWorker extends EventEmitter {
  constructor({ text = '你好，欢迎参加会议。', delayMs = 0, readyMessage = { type: 'ready' } } = {}) {
    super();
    this.text = text;
    this.delayMs = delayMs;
    this.messages = [];
    this.timers = new Set();
    queueMicrotask(() => this.emit('message', readyMessage));
  }

  postMessage(message) {
    this.messages.push(message);
    if (message.type !== 'transcribe') return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.emit('message', {
        type: 'result',
        taskId: message.taskId,
        text: this.text,
      });
    }, this.delayMs);
    this.timers.add(timer);
  }

  terminate() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.emit('exit', 0);
    return Promise.resolve(0);
  }
}

class ControlledSenseVoiceWorker extends EventEmitter {
  constructor() {
    super();
    this.pending = [];
    this.transcribedSampleCounts = [];
    queueMicrotask(() => this.emit('message', { type: 'ready' }));
  }

  postMessage(message) {
    if (message.type !== 'transcribe') return;
    this.pending.push(message);
    this.transcribedSampleCounts.push(message.samples.length);
  }

  completeNext(text = '最终转录。') {
    const message = this.pending.shift();
    assert.ok(message, 'expected a pending SenseVoice inference');
    this.emit('message', { type: 'result', taskId: message.taskId, text });
  }

  terminate() {
    this.emit('exit', 0);
    return Promise.resolve(0);
  }
}

test('LocalSenseVoiceSTT bounds queued inference without dropping final audio', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const segmentCount = 20;
  const samplesPerSegment = 1600;
  const expectedSamples = segmentCount * samplesPerSegment;
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  await sleep(0);
  for (let index = 0; index < segmentCount; index += 1) {
    stt.dispatchFinal(new Float32Array(samplesPerSegment).fill((index + 1) / 100));
  }

  assert.equal(stt.inFlightTasks, 1, 'only one recognition may be submitted at a time');
  assert.ok(stt.pendingAudio.length <= 8, 'pending segment count must remain bounded');

  while (worker.transcribedSampleCounts.reduce((sum, count) => sum + count, 0) < expectedSamples) {
    worker.completeNext();
    await sleep(0);
  }
  worker.completeNext();
  await stt.drainFinals(1000);

  assert.equal(
    worker.transcribedSampleCounts.reduce((sum, count) => sum + count, 0),
    expectedSamples,
    'all final audio samples must reach recognition',
  );
  assert.equal(stt.pendingAudio.length, 0);
  assert.equal(stt.inFlightTasks, 0);
  assert.ok(transcripts.length < segmentCount, 'queue pressure should coalesce transcript events');
  assert.equal(
    transcripts.reduce((sum, transcript) => sum + (transcript.coalescedFromCount ?? 1), 0),
    segmentCount,
    'coalescing metadata must account for every final VAD segment',
  );
  stt.stop();
});

test('LocalSenseVoiceSTT preserves final transcript order while speaker annotation runs asynchronously', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.setSpeakerVerificationAnnotator({
    annotate: async (samples) => {
      if (samples[0] < 0.15) await sleep(80);
      return undefined;
    },
  });
  stt.on('transcript', event => transcripts.push(event.text));

  stt.start();
  await sleep(0);
  stt.dispatchFinal(new Float32Array(1600).fill(0.1));
  stt.dispatchFinal(new Float32Array(1600).fill(0.2));
  worker.completeNext('第一句。');
  await sleep(0);
  worker.completeNext('第二句。');
  await stt.drainFinals(1000);

  assert.deepEqual(transcripts, ['第一句。', '第二句。']);
  stt.stop();
});

test('LocalSenseVoiceSTT bounds asynchronous speaker annotation backlog', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const annotationReleases = [];
  let activeAnnotations = 0;
  let maxActiveAnnotations = 0;
  stt.setSpeakerVerificationAnnotator({
    annotate: () => new Promise((resolve) => {
      activeAnnotations += 1;
      maxActiveAnnotations = Math.max(maxActiveAnnotations, activeAnnotations);
      annotationReleases.push(() => {
        activeAnnotations -= 1;
        resolve(undefined);
      });
    }),
  });

  stt.start();
  await sleep(0);
  for (let index = 0; index < 6; index += 1) {
    stt.dispatchFinal(new Float32Array(1600).fill((index + 1) / 100));
  }
  while (worker.pending.length > 0) {
    worker.completeNext();
    await sleep(0);
  }

  assert.ok(maxActiveAnnotations <= 2, 'speaker annotation backlog must remain bounded');
  assert.equal(
    worker.transcribedSampleCounts.length,
    2,
    'recognition should continue while the first speaker annotation is pending',
  );
  for (let guard = 0; guard < 20 && (stt.pendingAudio.length > 0 || stt.inFlightTasks > 0 || stt.inFlightAnnotations > 0); guard += 1) {
    annotationReleases.splice(0).forEach(release => release());
    await sleep(0);
    while (worker.pending.length > 0) {
      worker.completeNext();
      await sleep(0);
    }
  }
  await stt.drainFinals(1000);
  stt.stop();
});

test('LocalSenseVoiceSTT ignores duplicate worker finals without losing the next final', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event.text));

  stt.start();
  await sleep(0);
  stt.dispatchFinal(new Float32Array(1600).fill(0.1));
  stt.dispatchFinal(new Float32Array(1600).fill(0.2));
  worker.completeNext('第一句。');
  await sleep(0);
  await stt.handleWorkerMessage({ type: 'result', taskId: 'sensevoice-1', text: '第一句。' });
  worker.completeNext('第二句。');
  await stt.drainFinals(1000);

  assert.deepEqual(transcripts, ['第一句。', '第二句。']);
  stt.stop();
});

test('LocalSenseVoiceSTT drain timeout warns but never abandons a pending final', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event.text));

  stt.start();
  await sleep(0);
  stt.dispatchFinal(new Float32Array(1600).fill(0.1));
  let drained = false;
  const draining = stt.drainFinals(10).then(() => { drained = true; });
  await sleep(70);

  assert.equal(drained, false, 'timeout must not abandon an accepted final segment');
  worker.completeNext('不能丢失的最终结果。');
  await draining;
  assert.deepEqual(transcripts, ['不能丢失的最终结果。']);
  stt.stop();
});

test('LocalSenseVoiceSTT keeps producing meeting transcripts after GPU initialization falls back to CPU', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker({
    readyMessage: {
      type: 'ready',
      providerRequested: 'coreml',
      providerActual: 'cpu',
      fallbackReason: 'candidate_initialization_failed',
      initializationMs: 456,
    },
  });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));
  stt.start();
  await sleep(0);
  assert.deepEqual(stt.getHardwareDiagnostics(), {
    providerRequested: 'coreml',
    providerActual: 'cpu',
    fallbackReason: 'candidate_initialization_failed',
    initializationMs: 456,
  });
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();
  assert.equal(transcripts[0]?.text, '你好，欢迎参加会议。');
});

test('LocalSenseVoiceSTT emits a final transcript from a completed segment', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [
    {
      text: '你好，欢迎参加会议。',
      isFinal: true,
      confidence: 0.9,
    },
  ]);
  assert.equal(worker.messages.some(message => message.type === 'transcribe'), true);
});

test('LocalSenseVoiceSTT drainFinals waits for in-flight recognition', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker({ text: '最终中文转写。', delayMs: 100 });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  const startedAt = Date.now();
  await stt.drainFinals(1000);
  const elapsedMs = Date.now() - startedAt;
  stt.stop();

  assert.ok(elapsedMs >= 90);
  assert.equal(transcripts[0]?.text, '最终中文转写。');
});

test('LocalSenseVoiceSTT drainFinals waits for bounded speaker annotation before transcript emission', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const { SpeakerVerificationAnnotator } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/services/speaker/SpeakerVerificationAnnotator.js')).href);
  const worker = new FakeSenseVoiceWorker({ text: '这是我的发言。' });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.setSpeakerVerificationAnnotator(new SpeakerVerificationAnnotator({
    getMode: () => 'local',
    timeoutMs: 200,
    service: {
      verify: async () => {
        await sleep(120);
        return {
          status: 'verified',
          speakerVerification: {
            provider: 'local-speaker-verification',
            profileId: 'me',
            isMe: true,
            confidence: 0.93,
            threshold: 0.72,
          },
        };
      },
    },
  }));
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm(16000 * 2 * 2));
  stt.notifySpeechEnded();
  const startedAt = Date.now();
  await stt.drainFinals(1000);
  const elapsedMs = Date.now() - startedAt;
  stt.stop();

  assert.ok(elapsedMs >= 110);
  assert.equal(transcripts.length, 1);
  assert.equal(transcripts[0].speakerVerification?.isMe, true);
});

test('LocalSenseVoiceSTT emits transcript when speaker verification service hangs', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const { SpeakerVerificationAnnotator } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/services/speaker/SpeakerVerificationAnnotator.js')).href);
  const worker = new FakeSenseVoiceWorker({ text: '验证服务超时不应阻塞。' });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.setSpeakerVerificationAnnotator(new SpeakerVerificationAnnotator({
    getMode: () => 'local',
    timeoutMs: 20,
    service: { verify: () => new Promise(() => {}) },
  }));
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [{ text: '验证服务超时不应阻塞。', isFinal: true, confidence: 0.9 }]);
});

test('LocalSenseVoiceSTT emits SenseVoice emotion metadata without polluting transcript text', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker({ text: '<|zh|><|ANGRY|><|Speech|>这个不对。' });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [
    {
      text: '这个不对。',
      isFinal: true,
      confidence: 0.9,
      emotion: 'angry',
      emotionSource: 'sensevoice',
    },
  ]);
});

test('LocalSenseVoiceSTT applies final term correction while preserving SenseVoice metadata', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker({ text: '<|zh|><|HAPPY|><|Speech|>内提夫利很好用。' });
  const stt = new LocalSenseVoiceSTT({
    workerFactory: () => worker,
    termCorrection: {
      enabled: true,
      terms: [{ id: '1', canonical: 'Natively', variants: ['内提夫利'], enabled: true }],
    },
  });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [
    {
      text: 'Natively很好用。',
      isFinal: true,
      confidence: 0.9,
      emotion: 'happy',
      emotionSource: 'sensevoice',
    },
  ]);
});

test('LocalSenseVoiceSTT suppresses short SenseVoice language-drift hallucinations', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const cases = [
    '<|en|><|NEUTRAL|><|Speech|>There.',
    '<|ja|><|NEUTRAL|><|Speech|>といでね。',
  ];

  for (const text of cases) {
    const worker = new FakeSenseVoiceWorker({ text });
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
    const transcripts = [];
    stt.on('transcript', event => transcripts.push(event));

    stt.setRecognitionLanguage('chinese');
    stt.start();
    stt.write(loudPcm());
    stt.notifySpeechEnded();
    await stt.drainFinals(1000);
    stt.stop();

    assert.deepEqual(transcripts, []);
  }
});

test('LocalSenseVoiceSTT keeps normal Chinese and mixed business transcript text', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new FakeSenseVoiceWorker({ text: '<|zh|><|NEUTRAL|><|Speech|>我们讨论 API、SSO 和 PLM 集成。' });
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const transcripts = [];
  stt.on('transcript', event => transcripts.push(event));

  stt.setRecognitionLanguage('chinese');
  stt.start();
  stt.write(loudPcm());
  stt.notifySpeechEnded();
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [
    {
      text: '我们讨论 API、SSO 和 PLM 集成。',
      isFinal: true,
      confidence: 0.9,
    },
  ]);
});

describe('LocalSenseVoiceSTT — VAD flush timing', () => {
  test('notifySpeechEnded debounce is cancelled when audio continues', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });

    stt.start();
    stt.write(loudPcm());
    stt.notifySpeechEnded();
    await sleep(200);
    stt.write(loudPcm());
    await sleep(850);

    assert.equal(worker.messages.some(message => message.type === 'transcribe'), false);
    stt.stop();
  });

  test('notifySpeechEnded debounce flushes VAD when no audio resumes', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });

    stt.start();
    stt.write(loudPcm());
    stt.notifySpeechEnded();
    await sleep(900);

    assert.equal(worker.messages.some(message => message.type === 'transcribe'), true);
    stt.stop();
  });

  test('finalize flushes VAD immediately without waiting for debounce', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });

    stt.start();
    stt.write(loudPcm());
    stt.notifySpeechEnded();
    stt.finalize();
    await sleep(20);

    assert.equal(worker.messages.some(message => message.type === 'transcribe'), true);
    stt.stop();
  });
});

describe('LocalSenseVoiceSTT — lifecycle guards', () => {
  test('start() is idempotent: a second call does not spawn a second worker', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    let spawnCount = 0;
    const makeWorker = () => {
      spawnCount++;
      return new FakeSenseVoiceWorker();
    };
    const stt = new LocalSenseVoiceSTT({ workerFactory: makeWorker });
    stt.start();
    stt.start();
    assert.equal(spawnCount, 1);
    stt.stop();
  });

  test('stop() is a no-op when the STT is not active', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => new FakeSenseVoiceWorker() });
    // Never started — must not throw and must not invoke the worker factory.
    assert.doesNotThrow(() => stt.stop());
  });

  test('write() before start() is silently dropped (no VAD, no transcribe)', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
    const transcripts = [];
    stt.on('transcript', e => transcripts.push(e));
    stt.write(loudPcm());
    // No transcribe posted, no transcript emitted.
    assert.equal(worker.messages.some(message => message.type === 'transcribe'), false);
    assert.equal(transcripts.length, 0);
  });

  test('notifySpeechEnded before start() does not throw', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => new FakeSenseVoiceWorker() });
    assert.doesNotThrow(() => stt.notifySpeechEnded());
    assert.doesNotThrow(() => stt.finalize());
  });

  test('drainFinals returns immediately when no audio is pending', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => new FakeSenseVoiceWorker() });
    stt.start();
    // No write/notify — pendingAudio is empty and inFlightTasks is 0.
    const startedAt = Date.now();
    await stt.drainFinals(2000);
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 100, `expected fast path, took ${elapsedMs}ms`);
    stt.stop();
  });
});

describe('LocalSenseVoiceSTT — configuration setters', () => {
  test('setRecognitionLanguage("") falls back to "chinese"', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => new FakeSenseVoiceWorker() });
    stt.setRecognitionLanguage('');
    assert.equal(stt._languageKey, 'chinese');
    stt.setRecognitionLanguage('english-us');
    assert.equal(stt._languageKey, 'english-us');
  });

  test('setChannel trims whitespace and accepts nullish values', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => new FakeSenseVoiceWorker() });
    stt.setChannel('  system  ');
    assert.equal(stt.channelLabel, 'system');
    stt.setChannel('');
    assert.equal(stt.channelLabel, '');
    stt.setChannel(null);
    assert.equal(stt.channelLabel, '');
  });
});

describe('LocalSenseVoiceSTT — worker error handling', () => {
  test('worker "error" event clears pendingAudio and re-emits the error', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    // Use a silent worker that never resolves tasks so inFlight stays > 0.
    const worker = new FakeSenseVoiceWorker({ text: '', delayMs: 60_000 });
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
    const errors = [];
    stt.on('error', err => errors.push(err));
    stt.start();
    // Push enough loud audio to emit at least one VAD segment.
    for (let i = 0; i < 5; i++) stt.write(loudPcm());
    stt.finalize();
    // Wait one tick so dispatchFinal has run, then another so the FakeWorker
    // postMessage setTimeout can't drain pendingAudio.
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    const before = stt.pendingAudio.length + stt.inFlightTasks;
    assert.ok(before > 0, `expected pendingAudio+inFlightTasks > 0, got ${before}`);
    const boom = new Error('worker exploded');
    worker.emit('error', boom);
    assert.equal(stt.pendingAudio.length, 0);
    assert.equal(stt.inFlightTasks, 0);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].message, 'worker exploded');
    stt.stop();
  });

  test('worker non-zero exit while active emits a descriptive error', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
    const errors = [];
    stt.on('error', err => errors.push(err));
    stt.start();
    worker.emit('exit', 137);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /exited with code 137/);
    stt.stop();
  });

  test('worker non-zero exit while inactive is suppressed', async () => {
    const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
    const worker = new FakeSenseVoiceWorker();
    const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
    const errors = [];
    stt.on('error', err => errors.push(err));
    stt.start();
    stt.stop();
    worker.emit('exit', 1);
    assert.equal(errors.length, 0);
  });
});

test('identity annotation failure preserves SenseVoice text', async () => {
  const { LocalSenseVoiceSTT }=await loadLocalSenseVoiceSTT();
  const worker=new ControlledSenseVoiceWorker();
  const stt=new LocalSenseVoiceSTT({workerFactory:()=>worker});
  const transcripts=[];
  stt.on('error',()=>{});
  stt.on('transcript',x=>transcripts.push(x));
  stt.setSpeakerVerificationAnnotator({annotate:async()=>{throw new Error('identity unavailable');}});
  stt.start(); await sleep(0);
  stt.dispatchFinal(new Float32Array(32000).fill(0.2));
  worker.completeNext('身份失败也要保留文字。');
  await stt.drainFinals(500);
  assert.equal(transcripts[0]?.text,'身份失败也要保留文字。');
  assert.equal(transcripts[0]?.speakerVerification,undefined);
  stt.stop();
});

test('term config is read at actual emission after asynchronous identity annotation', async t => {
 const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
 let config={enabled:true,terms:[{id:'fixture',canonical:'旧项目',variants:['星州'],enabled:true}]};
 let release;const gate=new Promise(resolve=>release=resolve);
 const worker=new ControlledSenseVoiceWorker();
 const stt=new LocalSenseVoiceSTT({workerFactory:()=>worker,getTermCorrectionConfig:()=>config});
 t.after(()=>{release();stt.stop();});
 stt.setSpeakerVerificationAnnotator({annotate:async()=>{await gate;return undefined;}});
 const events=[];stt.on('transcript',event=>events.push(event));stt.start();await sleep(0);
 stt.dispatchFinal(new Float32Array(1600).fill(.1));worker.completeNext('讨论星州接口。');await sleep(0);
 config={enabled:true,terms:[{id:'fixture',canonical:'星舟',variants:['星州'],enabled:true}]};release();await stt.drainFinals(1000);
 assert.equal(events[0].text,'讨论星舟接口。');
 config={...config,enabled:false};stt.dispatchFinal(new Float32Array(1600).fill(.1));worker.completeNext('讨论星州接口。');await stt.drainFinals(1000);
 assert.equal(events[1].text,'讨论星州接口。');assert.equal(events[0].text,'讨论星舟接口。');
});

test('SenseVoice previews open speech without consuming samples or duplicating finals', async t => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const events = [];
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.start();
  t.after(() => stt.stop());
  await sleep(0);
  stt.write(loudPcm(33600));
  worker.completeNext('<|zh|><|HAPPY|>项目');
  await sleep(0);
  assert.deepEqual(events, [['项目', false]]);
  stt.write(loudPcm(33600));
  worker.completeNext('项目');
  await sleep(0);
  stt.write(loudPcm(33600));
  worker.completeNext('项目启动');
  await sleep(0);
  stt.finalize();
  worker.completeNext('项目启动。');
  await stt.drainFinals();
  assert.deepEqual(worker.transcribedSampleCounts, [16800, 33600, 50400, 50400]);
  assert.deepEqual(events, [['项目', false], ['项目启动', false], ['项目启动。', true]]);
});

test('SenseVoice drops in-flight preview at VAD close and prioritizes the final', async t => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const events = [];
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.start();
  t.after(() => stt.stop());
  await sleep(0);
  stt.write(loudPcm(33600));
  stt.write(loudPcm(33600));
  stt.write(Buffer.alloc(32000));
  worker.completeNext('过期');
  await sleep(0);
  worker.completeNext('定稿');
  await stt.drainFinals();
  assert.equal(worker.transcribedSampleCounts.length, 2);
  assert.deepEqual(events, [['定稿', true]]);
});

test('SenseVoice suppresses silence and hallucinations and clears a rejected final', async t => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  stt.setRecognitionLanguage('chinese');
  const events = [];
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.start();
  t.after(() => stt.stop());
  await sleep(0);
  stt.write(Buffer.alloc(33600));
  assert.equal(worker.pending.length, 0);
  stt.write(loudPcm(33600));
  worker.completeNext('<|en|>thanks.');
  await sleep(0);
  stt.write(loudPcm(33600));
  worker.completeNext('预览');
  await sleep(0);
  stt.finalize();
  worker.completeNext('');
  await stt.drainFinals();
  assert.deepEqual(events, [['预览', false], ['', false]]);
});

test('SenseVoice ignores a preview returned after stopping while draining the accepted final', async () => {
  const { LocalSenseVoiceSTT } = await loadLocalSenseVoiceSTT();
  const worker = new ControlledSenseVoiceWorker();
  const stt = new LocalSenseVoiceSTT({ workerFactory: () => worker });
  const events = [];
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.start();
  await sleep(0);
  stt.write(loudPcm(33600));
  stt.stop();
  worker.completeNext('过期预览');
  await sleep(0);
  worker.completeNext('保留定稿');
  await sleep(0);
  assert.deepEqual(events, [['保留定稿', true]]);
});
