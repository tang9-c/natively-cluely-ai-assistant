import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mainMethods } from './helpers/onboardingRuntime.mjs';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';

const App = mainMethods(['routeTranscriptPayload', 'discardLiveTranscript'], { performance });
const { SessionTracker } = loadReplyModule('electron/SessionTracker.ts', { './llm': {} });
const { LiveRAGIndexer } = loadReplyModule('electron/rag/LiveRAGIndexer.ts');
const { RAGManager } = loadReplyModule('electron/rag/RAGManager.ts', { './EmbeddingPipeline': {}, '../db/DatabaseManager': {} });

function fixture(t) {
  const session = new SessionTracker();
  const chunks = [];
  const pipeline = { isReady: () => false, ensureInitialized: async () => {} };
  const store = {
    saveChunks(batch) { chunks.push(...batch.map(item => item.text)); return []; },
    deleteChunksForMeeting() { chunks.length = 0; },
  };
  const index = new LiveRAGIndexer(store, pipeline);
  t.after(() => index.dispose());
  const ragManager = Object.assign(Object.create(RAGManager.prototype), {
    embeddingPipeline: pipeline, liveIndexer: index, pendingLiveSegments: [],
    db: { prepare: () => ({ run: () => ({changes: 1}) }) }, vectorStore: store,
  });
  const app = Object.assign(new App(), {
    isMeetingActive: true, liveRetention: true, ragManager,
    logMeetingEchoDiagnostics() {}, recordOnboardingMeetingEvent() {}, transcriptIpcBatcher: { enqueue() {} },
    intelligenceManager: {
      getSessionGeneration: () => session.getSessionGeneration(),
      canPersistMeeting: () => session.canPersistMeeting('forever'),
      handleTranscript: (segment, onRemoved) => session.handleTranscript(segment, onRemoved),
    },
  });
  const send = (segmentId, text, editRevision = 0, timestamp = 1000) =>
    app.routeTranscriptPayload({ speaker: 'user', segmentId, text, editRevision, timestamp, final: true });
  return { session, chunks, index, ragManager, pipeline, send };
}

test('continuous finals append raw fragments exactly once and revocation discards the live index', async t => {
  const {session, chunks, index, send} = fixture(t);
  await index.start('fixture');
  send('a', '本次项目的交付日期');
  send('b', '确定在周三。', 0, 1200);
  send('b', '确定在周三。', 0, 1200);
  assert.deepEqual(index.acceptedSegments.map(s => s.text), ['本次项目的交付日期', '确定在周三。']);
  assert.deepEqual(session.getFullTranscript().map(s => s.text), ['本次项目的交付日期确定在周三。']);
  await index.tick(true);
  assert.equal(chunks.length, 1);
  session.canPersistMeeting('never');
  send('c', '禁存内容。');
  assert.equal(index.isRunning(), false);
  assert.deepEqual(chunks, []);
});

for (const stage of ['initializing', 'buffered', 'indexed']) {
  test(`a revised or removed final cannot leave stale live text while ${stage}`, async t => {
    const {chunks, index, ragManager, pipeline, send} = fixture(t);
    const gate = Promise.withResolvers();
    if (stage === 'initializing') pipeline.ensureInitialized = () => gate.promise;
    const starting = ragManager.startLiveIndexing('fixture');
    if (stage !== 'initializing') await starting;
    send('a', '原定到货日期为周三。');
    send('b', '卸货地点在西门。', 0, 4000);
    if (stage === 'indexed') await index.tick(true);
    send('a', '更正到货日期为周五。', 1);
    send('b', 'CONTEXT: internal', 1, 4000);
    assert.deepEqual(chunks, []);
    gate.resolve(); await starting;
    await index.tick(true);
    assert.deepEqual(chunks, ['更正到货日期为周五。']);
    send('a', 'CONTEXT: internal', 2);
    await index.tick(true);
    assert.deepEqual(chunks, []);
  });
}

test('revising and deleting a merged alias updates the full live turn without repeating the prefix', async t => {
  const {chunks, index, send} = fixture(t);
  await index.start('fixture');
  send('a', '本次项目的交付日期');
  send('b', '确定在周三。', 0, 1200);
  await index.tick(true);
  send('b', '确定在周五。', 1, 1200);
  await index.tick(true);
  assert.deepEqual(chunks, ['本次项目的交付日期确定在周五。']);
  send('b', 'CONTEXT: internal', 2, 1200);
  assert.deepEqual(chunks, []);
});

test('editing the first of two same-time turns preserves the original speech order', async t => {
  const { index, send } = fixture(t);
  await index.start('fixture');
  send('a', '初步考虑周三交付。');
  send('b', '请先安排验收。');
  send('a', '更正为周五交付。', 1);
  assert.deepEqual(index.acceptedSegments.map(s => s.segmentId), ['a', 'b']);
});
