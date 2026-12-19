import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { STT_REGISTRY } = require('../../../dist-electron/electron/audio/sttRegistry.js');
const voice = Buffer.alloc(6400, 7);

class Socket extends EventEmitter {
  readyState = 0;
  bufferedAmount = 0;
  sent = [];
  open() { this.readyState = 1; this.emit('open'); }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.emit('close'); }
  terminate() { this.close(); }
  result(text, gzip = false, last = false) {
    const json = Buffer.from(JSON.stringify({ result: { text } }));
    const body = gzip ? gzipSync(json) : json;
    const header = Buffer.from([0x11, last ? 0x93 : 0x91, gzip ? 0x11 : 0x10, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    header.writeUInt32BE(body.length, 8);
    this.emit('message', Buffer.concat([header, body]));
  }
}

function channel(t, speaker = 'user') {
  const stt = STT_REGISTRY['doubao-auc'].factory('test-key', speaker);
  const sockets = [], events = [], uploads = [];
  stt.options.preview.connect = (url, options) => {
    const socket = Object.assign(new Socket(), { url, options });
    sockets.push(socket);
    return socket;
  };
  stt.uploadAudio = async wav => { uploads.push(wav); return '定稿'; };
  stt.on('transcript', e => events.push([e.text, e.isFinal]));
  stt.start();
  t.after(() => stt.stop());
  return { stt, sockets, events, uploads };
}

test('SAUC streams before VAD and deduplicates full hypotheses, only AUC finalizes', async t => {
  const { stt, sockets, events, uploads } = channel(t);
  stt.write(voice.subarray(0, 3200));
  assert.equal(sockets.length, 0);
  stt.write(voice.subarray(3200));
  const [ws] = sockets;
  stt.write(voice);
  ws.open();
  assert.equal(ws.options.headers['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration');
  assert.equal(ws.options.headers['X-Api-Key'], 'test-key');
  assert.deepEqual(ws.sent.map(b => b[1]), [0x10, 0x20, 0x20]);
  assert.equal(JSON.parse(ws.sent[0].subarray(8)).audio.rate, 16000);
  assert.deepEqual(ws.sent[1].subarray(8), voice);
  ws.result('蓝桥');
  ws.result(' 蓝桥 ');
  ws.result('蓝桥项目', true, true);
  assert.deepEqual(events, [['蓝桥', false], ['蓝桥项目', false]]);
  assert.equal(uploads.length, 0);
  stt.notifySpeechEnded();
  ws.result('迟到');
  await stt.drainFinals();
  assert.equal(ws.sent.at(-1)[1], 0x22);
  assert.deepEqual(uploads[0].subarray(44), Buffer.concat([voice, voice]));
  assert.deepEqual(events.slice(2), [['定稿', true]]);
});

test('silent audio opens no socket and stereo 48 kHz is sent as mono 16 kHz', async t => {
  const { stt, sockets, uploads } = channel(t);
  stt.setSampleRate(48000);
  stt.setAudioChannelCount(2);
  stt.write(Buffer.alloc(38400));
  await stt.drainFinals();
  assert.equal(sockets.length + uploads.length, 0);
  stt.write(Buffer.alloc(38400, 5));
  sockets[0].open();
  assert.equal(sockets[0].sent[1].length, 6408);
  await stt.drainFinals();
  assert.deepEqual(sockets[0].sent[1].subarray(8), uploads[0].subarray(44));
});

test('mic and system preview sockets operate independently', async t => {
  const mic = channel(t), system = channel(t, 'interviewer');
  for (const c of [mic, system]) { c.stt.write(voice); c.sockets[0].open(); }
  mic.sockets[0].result('我');
  await mic.stt.drainFinals();
  system.sockets[0].result('对方');
  assert.deepEqual(mic.events, [['我', false], ['定稿', true]]);
  assert.deepEqual(system.events, [['对方', false]]);
});

for (const failure of ['error', 'malformed', 'backpressure', 'close']) {
  test('SAUC ' + failure + ' preserves AUC final and throttles reconnects', async t => {
    const { stt, sockets, events } = channel(t);
    stt.write(voice);
    const [ws] = sockets;
    ws.open();
    if (failure === 'error') ws.emit('error', new Error('unavailable'));
    if (failure === 'malformed') ws.emit('message', Buffer.from([0x11, 0x91, 0x10]));
    if (failure === 'backpressure') { ws.bufferedAmount = 100000; stt.write(voice); }
    if (failure === 'close') ws.close();
    ws.result('忽略');
    await stt.drainFinals();
    stt.write(voice);
    await stt.drainFinals();
    assert.equal(sockets.length, 1);
    assert.deepEqual(events, [['定稿', true], ['定稿', true]]);
  });
}

test('a slow AUC final cannot erase a newer partial on the same channel', async t => {
  const { stt, sockets, events } = channel(t);
  const pending = Promise.withResolvers();
  stt.uploadAudio = () => pending.promise;
  stt.write(voice);
  stt.notifySpeechEnded();
  const first = stt.currentUploadPromise;
  stt.write(voice);
  sockets[1].open();
  sockets[1].result('第二段');
  pending.resolve('第一段');
  await first;
  assert.deepEqual(events.slice(-2), [['第一段', true], ['第二段', false]]);
});

for (const failure of ['empty', 'rejected']) {
  test('AUC ' + failure + ' clears preview without manufacturing a final', async t => {
    const { stt, sockets, events } = channel(t);
    stt.on('error', () => {});
    stt.uploadAudio = async () => {
      if (failure === 'rejected') throw new Error('failed');
      return { utterances: [] };
    };
    stt.write(voice);
    sockets[0].open();
    sockets[0].result('预览');
    await stt.drainFinals();
    assert.deepEqual(events, [['预览', false], ['', false]]);
  });
}

test('stop during handshake and immediate restart discard late socket and upload results', async t => {
  const { stt, sockets, events } = channel(t);
  const pending = Promise.withResolvers();
  stt.uploadAudio = () => pending.promise;
  stt.write(voice);
  stt.stop();
  assert.equal(sockets[0].readyState, 3);
  stt.start();
  sockets[0].result('旧预览');
  pending.resolve('旧定稿');
  await stt.drainFinals();
  assert.deepEqual(events, []);
});

test('preserves pauses after speech starts and closes the old socket on key change', async t => {
  const { stt, sockets, events } = channel(t);
  stt.write(voice);
  sockets[0].open();
  stt.write(Buffer.alloc(6400));
  assert.deepEqual(sockets[0].sent.at(-1).subarray(8), Buffer.alloc(6400));
  stt.setApiKey('new-key');
  sockets[0].result('旧连接');
  stt.write(voice);
  assert.equal(sockets[1].options.headers['X-Api-Key'], 'new-key');
  assert.deepEqual(events, []);
  await stt.drainFinals();
});
