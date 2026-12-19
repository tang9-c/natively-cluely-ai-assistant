import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const restSttPath = path.resolve(root, 'dist-electron/electron/audio/RestSTT.js');
const clientPath = path.resolve(root, 'dist-electron/electron/audio/doubaoAucClient.js');

async function loadRestSTT() {
  return import(pathToFileURL(restSttPath).href);
}

async function loadClient() {
  return import(pathToFileURL(clientPath).href);
}

async function withQCloudAucTableEnv(values, fn) {
  const previousBoostingTableName = process.env.QCLOUD_AUC_BOOSTING_TABLE_NAME;
  const previousCorrectTableName = process.env.QCLOUD_AUC_CORRECT_TABLE_NAME;
  try {
    if (Object.prototype.hasOwnProperty.call(values, 'boosting')) {
      process.env.QCLOUD_AUC_BOOSTING_TABLE_NAME = values.boosting;
    } else {
      delete process.env.QCLOUD_AUC_BOOSTING_TABLE_NAME;
    }
    if (Object.prototype.hasOwnProperty.call(values, 'correct')) {
      process.env.QCLOUD_AUC_CORRECT_TABLE_NAME = values.correct;
    } else {
      delete process.env.QCLOUD_AUC_CORRECT_TABLE_NAME;
    }
    await fn();
  } finally {
    if (previousBoostingTableName === undefined) {
      delete process.env.QCLOUD_AUC_BOOSTING_TABLE_NAME;
    } else {
      process.env.QCLOUD_AUC_BOOSTING_TABLE_NAME = previousBoostingTableName;
    }
    if (previousCorrectTableName === undefined) {
      delete process.env.QCLOUD_AUC_CORRECT_TABLE_NAME;
    } else {
      process.env.QCLOUD_AUC_CORRECT_TABLE_NAME = previousCorrectTableName;
    }
  }
}

test('QCLOUD API speech channel uses Bearer auth and QCLOUD advanced AUC endpoints', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');

  assert.equal(stt.config.submitEndpoint.endsWith('/v1/doubao/audio/auc/submit'), true);
  assert.equal(stt.config.queryEndpoint.endsWith('/v1/doubao/audio/auc/query'), true);
  assert.deepEqual(stt.config.authHeader, { Authorization: 'Bearer qcloud-test-key' });
  assert.equal(stt.config.uploadType, 'auc-multipart');
  assert.equal(stt.config.authHeader['X-Api-Key'], undefined);
  assert.equal(stt.config.authHeader['X-Api-Resource-Id'], undefined);
});

test('QCLOUD API speech channel multipart form enables speaker, emotion, utterances, ITN, and Doubao vocabulary tables', async () => {
  await withQCloudAucTableEnv({}, async () => {
    const { RestSTT } = await loadRestSTT();
    const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
    const fields = stt.config.buildMultipartFields?.();

    assert.deepEqual(fields, {
      model: 'bigmodel',
      enable_speaker_info: 'true',
      enable_emotion_detection: 'true',
      show_utterances: 'true',
      enable_itn: 'true',
      enable_ddc: 'true',
      boosting_table_name: 'doubaoboostingind',
      correct_table_name: 'doubaoreplacements',
    });
  });
});

test('QCLOUD API speech channel allows disabling DDC through a boolean option', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key', undefined, undefined, {
    enableDdc: false,
  });
  const fields = stt.config.buildMultipartFields?.();

  assert.equal(fields.enable_ddc, 'false');
});

test('QCLOUD API speech channel allows Doubao vocabulary table names to be overridden for validation', async () => {
  await withQCloudAucTableEnv({ boosting: 'custom-hotwords', correct: 'custom-replacements' }, async () => {
    const { RestSTT } = await loadRestSTT();
    const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
    const fields = stt.config.buildMultipartFields?.();

    assert.equal(fields.boosting_table_name, 'custom-hotwords');
    assert.equal(fields.correct_table_name, 'custom-replacements');
  });
});

test('QCLOUD API speech channel stays Chinese-first after explicit auto language update', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
  stt.setRecognitionLanguage('auto');
  const fields = stt.config.buildMultipartFields?.();

  assert.equal(fields.enable_speaker_info, 'true');
  assert.equal(fields.language, undefined);
  assert.equal(fields.lang, undefined);
  assert.equal(fields.locale, undefined);
});

test('QCLOUD API speech channel uploads low-volume microphone audio instead of treating it as silence', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key', undefined, undefined, {
    speaker: 'user',
  });
  const transcripts = [];
  const rawPcm = Buffer.alloc(8000);
  for (let offset = 0; offset < rawPcm.length; offset += 2) {
    rawPcm.writeInt16LE(20, offset);
  }

  stt.uploadAudio = async () => '低音量 QCLOUD 麦克风也应该上传';
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(rawPcm);
  await stt.drainFinals(1000);
  stt.stop();

  assert.deepEqual(transcripts, [
    {
      text: '低音量 QCLOUD 麦克风也应该上传',
      isFinal: true,
      confidence: 1,
    },
  ]);
});

test('QCLOUD API forwards non-neutral AUC utterance emotion metadata', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
  const transcripts = [];
  const rawPcm = Buffer.alloc(8000);
  for (let offset = 0; offset < rawPcm.length; offset += 2) {
    rawPcm.writeInt16LE(1000, offset);
  }

  stt.uploadAudio = async () => ({
    text: '这个风险很大。',
    utterances: [
      {
        text: '这个风险很大。',
        startMs: 0,
        endMs: 1200,
        providerSpeakerId: '1',
        emotion: 'angry',
      },
    ],
  });
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(rawPcm);
  await stt.drainFinals(1000);
  stt.stop();

  assert.equal(transcripts.length, 1);
  assert.equal(transcripts[0].emotion, 'angry');
  assert.equal(transcripts[0].emotionSource, 'qcloud');
  assert.equal(transcripts[0].diarizationProvider, 'qcloud');
});

test('QCLOUD API does not invent diarization metadata when AUC omits speaker_id', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
  const transcripts = [];

  stt.on('transcript', event => transcripts.push(event));
  await stt.emitUploadResult({
    text: '云端没有返回说话人。',
    utterances: [{ text: '云端没有返回说话人。', startMs: 0, endMs: 1200 }],
  }, Buffer.alloc(32_000));

  assert.equal(transcripts.length, 1);
  assert.equal(transcripts[0].speakerId, undefined);
  assert.equal(transcripts[0].speakerLabel, undefined);
  assert.equal(transcripts[0].providerSpeakerId, undefined);
  assert.equal(transcripts[0].diarizationProvider, undefined);
});

test('QCLOUD API does not forward neutral AUC utterance emotion metadata', async () => {
  const { RestSTT } = await loadRestSTT();
  const stt = new RestSTT('qcloud-stt', 'qcloud-test-key');
  const transcripts = [];
  const rawPcm = Buffer.alloc(8000);
  for (let offset = 0; offset < rawPcm.length; offset += 2) {
    rawPcm.writeInt16LE(1000, offset);
  }

  stt.uploadAudio = async () => ({
    text: '好的。',
    utterances: [
      {
        text: '好的。',
        startMs: 0,
        endMs: 500,
        providerSpeakerId: '1',
        emotion: 'neutral',
      },
    ],
  });
  stt.on('transcript', event => transcripts.push(event));

  stt.start();
  stt.write(rawPcm);
  await stt.drainFinals(1000);
  stt.stop();

  assert.equal(transcripts.length, 1);
  assert.equal(transcripts[0].emotion, undefined);
  assert.equal(transcripts[0].emotionSource, undefined);
});

test('saved QCLOUD provider IDs resolve to the user-facing QCLOUD API name', () => {
  const source = fs.readFileSync(path.join(root, 'src/utils/settingsDisplay.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('exports', outputText)(exports);

  for (const provider of ['qcloud-stt', 'natively']) {
    assert.equal(exports.getSpeechProviderLabel(provider), 'QCLOUD API');
  }
});

test('QCLOUD API speaker separation settings label uses the active provider name', () => {
  const settings = fs.readFileSync(path.join(root, 'src/components/SettingsOverlay.tsx'), 'utf8');
  assert.match(settings, /speakerSeparationProviderLabel = sttProvider === 'qcloud-stt' \? 'QCLOUD API' : 'Doubao AUC'/);
  assert.match(settings, /\$\{speakerSeparationProviderLabel\} 已开启说话人分离/);
  assert.doesNotMatch(settings, /Doubao AUC 已开启说话人分离'/);
});

test('QCLOUD API missing saved key warning does not expose internal provider wording', () => {
  const settings = fs.readFileSync(path.join(root, 'src/components/SettingsOverlay.tsx'), 'utf8');

  assert.match(settings, /QCLOUD API key 未配置/);
  assert.doesNotMatch(settings, /qcloud-stt key 未配置/i);
});

test('QCLOUD API key presence does not remap other saved STT providers in settings', () => {
  const settings = fs.readFileSync(path.join(root, 'src/components/SettingsOverlay.tsx'), 'utf8');
  const start = settings.indexOf('const normalizeVisibleSttProvider =');
  const end = settings.indexOf('    // Close STT dropdown when clicking outside', start);
  assert.ok(start >= 0 && end > start, 'normalizeVisibleSttProvider block should exist');
  const block = settings.slice(start, end);

  assert.match(block, /provider === 'natively'[\s\S]*return hasQCloudKey \? 'qcloud-stt' : 'local-sensevoice'/);
  assert.match(block, /provider === 'groq'/);
  assert.match(block, /provider === 'openai'/);
  assert.doesNotMatch(block, /return hasQCloudKey \? 'qcloud-stt' : 'doubao-auc'/);
});

test('QCLOUD API new-api AUC helper submits multipart and polls task_id with JSON query', async () => {
  const { transcribeNewApiDoubaoAucMultipartFile } = await loadClient();
  const calls = [];
  const result = await transcribeNewApiDoubaoAucMultipartFile({
    submitEndpoint: 'https://example.test/v1/doubao/audio/auc/submit',
    queryEndpoint: 'https://example.test/v1/doubao/audio/auc/query',
    authHeader: { Authorization: 'Bearer qcloud-test-key' },
    audioBuffer: Buffer.from('wav'),
    filename: 'sample.wav',
    contentType: 'audio/wav',
    formFields: {
      model: 'bigmodel',
      enable_speaker_info: 'true',
      enable_emotion_detection: 'true',
      show_utterances: 'true',
      enable_itn: 'true',
    },
    extractTranscript: data => data?.result?.text || '',
    post: async (url, body, options) => {
      calls.push({ url, body, headers: options.headers });
      if (url.endsWith('/submit')) return { data: { task_id: 'task-1' }, headers: {} };
      assert.deepEqual(body, { task_id: 'task-1' });
      return { data: { status_code: '20000000', result: { text: '完成' } }, headers: {} };
    },
    pollIntervalMs: 0,
  });

  assert.equal(result, '完成');
  assert.equal(calls[0].url.endsWith('/submit'), true);
  assert.equal(typeof calls[0].body.getBoundary, 'function');
  assert.equal(calls[0].headers.Authorization, 'Bearer qcloud-test-key');
  assert.match(calls[0].headers['content-type'] || calls[0].headers['Content-Type'], /multipart\/form-data/);
  assert.deepEqual(calls[1].body, { task_id: 'task-1' });
  assert.equal(calls[1].headers['Content-Type'], 'application/json');
});

test('QCLOUD API new-api AUC helper queries immediately before waiting between polls', async () => {
  const { transcribeNewApiDoubaoAucMultipartFile } = await loadClient();
  const startedAt = Date.now();
  const calls = [];
  const result = await transcribeNewApiDoubaoAucMultipartFile({
    submitEndpoint: 'https://example.test/v1/doubao/audio/auc/submit',
    queryEndpoint: 'https://example.test/v1/doubao/audio/auc/query',
    authHeader: { Authorization: 'Bearer qcloud-test-key' },
    audioBuffer: Buffer.from('wav'),
    filename: 'sample.wav',
    contentType: 'audio/wav',
    formFields: { model: 'bigmodel' },
    extractTranscript: data => data?.result?.text || '',
    post: async (url, body, options) => {
      calls.push({ url, body, headers: options.headers, elapsedMs: Date.now() - startedAt });
      if (url.endsWith('/submit')) return { data: { task_id: 'task-1' }, headers: {} };
      return { data: { status_code: '20000000', result: { text: '完成' } }, headers: {} };
    },
    pollIntervalMs: 2000,
  });

  assert.equal(result, '完成');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url.endsWith('/query'), true);
  assert.ok(calls[1].elapsedMs < 500, `first query should not wait for poll interval, got ${calls[1].elapsedMs}ms`);
});

test('IPC accepts QCLOUD API speech channel and tests it with the saved QCLOUD API key', () => {
  const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');

  assert.match(ipc, /\|\s*'qcloud-stt'/);
  assert.match(ipc, /provider === 'qcloud-stt'/);
  assert.match(ipc, /new FormData\(\)/);
  assert.match(ipc, /form\.append\('file'/);
  assert.match(ipc, /form\.append\('enable_speaker_info',\s*'true'\)/);
  assert.match(ipc, /form\.append\('enable_emotion_detection',\s*'true'\)/);
  assert.match(ipc, /form\.append\('show_utterances',\s*'true'\)/);
  assert.match(ipc, /Authorization:\s*`Bearer \$\{apiKey\.trim\(\)\}`/);
  assert.match(ipc, /QCLOUD_STT_SUBMIT_ENDPOINT/);
  assert.match(ipc, /if \(!response\.data\?\.task_id\)/);
  assert.match(ipc, /provider === 'qcloud-stt'\s*\? cm\.getNativelyApiKey\(\)/);
  assert.match(ipc, /provider === 'qcloud-stt'\s*\? QCLOUD_STT_SUBMIT_ENDPOINT/);
});

test('preload and renderer types include internal QCLOUD API speech channel id', () => {
  const preload = fs.readFileSync(path.join(root, 'electron/preload.ts'), 'utf8');
  const dts = fs.readFileSync(path.join(root, 'src/types/electron.d.ts'), 'utf8');

  assert.match(preload, /\|\s*'qcloud-stt'/);
  assert.match(dts, /\|\s*'qcloud-stt'/);
});

test('QCLOUD uses local snapshots before speech end and uploads the full audio only once', async t => {
  const { RestSTT } = await loadRestSTT();
  const events = [], uploads = [], sizes = [];
  let released = false;
  const stt = new RestSTT('qcloud-stt', 'test', undefined, undefined, {
    acquireLocalPreview: () => ({
      isReady: true,
      transcribe: async samples => {
        sizes.push(samples.length);
        return { text: '<|zh|>临时' };
      },
      release: () => { released = true; },
    }),
  });
  stt.uploadAudio = async wav => { uploads.push(wav); return '云端定稿'; };
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.setSampleRate(48000);
  stt.setAudioChannelCount(2);
  stt.start();
  t.after(() => stt.stop());
  stt.write(Buffer.alloc(192000, 5));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, [['临时', false]]);
  assert.equal(uploads.length, 0);
  stt.write(Buffer.alloc(192000, 5));
  await new Promise(resolve => setImmediate(resolve));
  await stt.drainFinals();
  stt.stop();
  assert.equal(released, true);
  assert.deepEqual(sizes, [16000, 32000]);
  assert.deepEqual(uploads.map(wav => wav.length), [64044]);
  assert.deepEqual(events, [['临时', false], ['云端定稿', true]]);
});

for (const mode of ['missing', 'init-error', 'inference-error', 'late']) {
  test('QCLOUD retains final when local preview is ' + mode, async t => {
    const { RestSTT } = await loadRestSTT();
    const events = [];
    const pending = Promise.withResolvers();
    const stt = new RestSTT('qcloud-stt', 'test', undefined, undefined, {
      acquireLocalPreview: () => {
        if (mode === 'missing') return undefined;
        if (mode === 'init-error') throw new Error('failed');
        return {
          isReady: true, release() {},
          transcribe: async () => {
            if (mode === 'inference-error') throw new Error('failed');
            return pending.promise;
          },
        };
      },
    });
    stt.uploadAudio = async () => '定稿';
    stt.on('transcript', e => events.push([e.text, e.isFinal]));
    stt.start();
    t.after(() => stt.stop());
    stt.write(Buffer.alloc(32000, 5));
    await stt.drainFinals();
    pending.resolve({ text: '迟到' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, [['定稿', true]]);
  });
}
