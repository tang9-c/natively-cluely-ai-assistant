import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import { mainMethods } from './helpers/onboardingRuntime.mjs';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';

const App = mainMethods(['routeTranscriptPayload', 'discardLiveTranscript'], { performance });
const { SessionTracker } = loadReplyModule('electron/SessionTracker.ts', { './llm': {} });
const { LiveRAGIndexer } = loadReplyModule('electron/rag/LiveRAGIndexer.ts');
const { VectorStore } = loadReplyModule('electron/rag/VectorStore.ts', { '../db/DatabaseManager': {} });
const { RAGManager } = loadReplyModule('electron/rag/RAGManager.ts', { './EmbeddingPipeline': {}, '../db/DatabaseManager': {} });

// Execute the overlay's batch handler with only the React setters replaced.
function overlayTranscript(items) {
  const source = readFileSync('src/components/NativelyInterface.tsx', 'utf8');
  const file = ts.createSourceFile('ui.tsx', source, ts.ScriptTarget.Latest, true);
  let callback;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(file).endsWith('.onNativeAudioTranscriptBatch')) {
      callback = node.arguments[0].getText(file);
    } else ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(callback);
  const code = ts.transpileModule('const receive = ' + callback, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  let rolling = [];
  const noop = () => {};
  const globals = {
    isRecordingRef: { current: false }, showSenseVoiceEmotion: noop, setHasUserTranscript: noop,
    setSttNotConfigured: noop, setSttUserStatus: noop, setSttUserError: noop, clearAudioWarning: noop,
    setRollingSegments: update => { rolling = update(rolling); },
  };
  new Function(...Object.keys(globals), code + ';return receive;')(...Object.values(globals))({ items });
  return rolling.map(item => item.text);
}

function fixture(t) {
  const session = new SessionTracker();
  const chunks = [];
  const delivered = [];
  const pipeline = { isReady: () => false, ensureInitialized: async () => {} };
  const store = Object.assign(Object.create(VectorStore.prototype), {
    db: {
      transaction: run => run,
      prepare: () => ({ get: () => chunks.length, run() {}, all: () => [] }),
    },
    saveChunks(batch) { chunks.push(...batch.map(item => item.text)); return []; },
    deleteChunksForMeeting() { chunks.length = 0; },
  });
  const index = new LiveRAGIndexer(store, pipeline);
  t.after(() => index.dispose());
  const ragManager = Object.assign(Object.create(RAGManager.prototype), {
    embeddingPipeline: pipeline, liveIndexer: index, pendingLiveSegments: [],
    db: { prepare: () => ({ run: () => ({changes: 1}) }) }, vectorStore: store,
  });
  const app = Object.assign(new App(), {
    isMeetingActive: true, liveRetention: true, ragManager,
    logMeetingEchoDiagnostics() {}, recordOnboardingMeetingEvent() {}, transcriptIpcBatcher: { enqueue(p) { delivered.push(p); } },
    intelligenceManager: {
      matchesPreview: segment => session.matchesPreview(segment),
      isStalePreview: (id, revision) => session.isStalePreview(id, revision),
      getSessionGeneration: () => session.getSessionGeneration(),
      canPersistMeeting: () => session.canPersistMeeting('forever'),
      handleTranscript: (segment, onRemoved) => session.handleTranscript(segment, onRemoved),
    },
  });
  const send = (segmentId, text, editRevision = 0, timestamp = 1000, extra = {}) =>
    app.routeTranscriptPayload({ speaker: 'user', segmentId, text, editRevision, timestamp, final: true, ...extra });
  return { session, chunks, index, ragManager, pipeline, send, store, delivered };
}

test('a copy with explicit expanded coverage replaces the suffix exactly once', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a','本次项目的交付日期');
  send('b','确定在周三',0,1100);
  send('m','本次项目的交付日期确定在周三',0,1100,{rawSegmentIds:['a','b']});
  send('c','下午三点。',0,1200);
  send('m','不连续修订',1,1100,{rawSegmentIds:['a','c']});
  assert.equal(session.getFullTranscript()[0].text,'本次项目的交付日期确定在周三下午三点。');
  const corrected = '本次项目的交付日期确定在周五下午四点。';
  send('m',corrected,1,1100,{rawSegmentIds:['a','b','c']});
  assert.deepEqual(session.getFullTranscript().map(s=>s.text),[corrected]);
  assert.deepEqual(index.acceptedSegments.map(s=>s.text),[corrected]);
  assert.deepEqual(overlayTranscript(delivered),[corrected]);
  send('b','已失去边界的片段',2,1100,{final:false});
  assert.equal(session.getLastInterimUser(),null);
});

test('a discarded fragment cannot reopen its preview after a rejected final', t => {
  const { session, send, delivered } = fixture(t);
  send('a','本次项目的交付日期');
  send('b','确定在周三',0,1100);
  send('b','CONTEXT: internal',2,1100);
  send('b','片段预览',3,1100,{final:false});
  send('b','片段定稿',3,1100);
  send('b','过期回放',3,1100,{final:false});
  assert.deepEqual(overlayTranscript(delivered),[]);
  assert.equal(session.getLastInterimUser(),null);
  send('a','主句恢复',1);
  assert.deepEqual(overlayTranscript(delivered),['主句恢复']);
});

test('an out-of-order interim cannot overwrite the version saved at stop', t => {
  const { session, send, delivered } = fixture(t);
  send('d','新',2,1100,{final:false});
  send('d','新预览',2,1100,{final:false});
  send('d','旧预览',1,1100,{final:false});
  assert.deepEqual(overlayTranscript(delivered),['新预览']);
  const other = {speaker:'interviewer', segmentId:'e', final:false, timestamp:2200};
  session.handleTranscript({...other,text:'对方新预览',editRevision:2});
  session.handleTranscript({...other,text:'对方旧预览',editRevision:1});
  session.flushInterimTranscript();
  assert.deepEqual(session.getFullTranscript().map(s=>s.text),['新预览','对方新预览']);
});

test('a copy correction preserves the suffix appended after the copy', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a','本次项目的交付日期');
  send('b','确定在周三',0,1100);
  send('m','本次项目的交付日期确定在周三',0,1100,{rawSegmentIds:['a','b']});
  send('c','下午三点。',0,1200);
  send('m','本次项目的交付日期确定在周五',1,1100,{rawSegmentIds:['a','b']});
  send('m','本次项目的交付日期确定在周六',2,1100);
  const expected = ['本次项目的交付日期确定在周六下午三点。'];
  assert.deepEqual(session.getFullTranscript().map(s => s.text),expected);
  assert.deepEqual(index.acceptedSegments.map(s => s.text),expected);
  assert.deepEqual(overlayTranscript(delivered),expected);
  assert.ok(session.getFullTranscript()[0].rawSegmentIds.includes('c'));
  send('b','CONTEXT: internal',3,1100);
  send('a','新交付日期待定。',1);
  send('m','旧副本更新。',4,1100,{rawSegmentIds:['a','b']});
  assert.deepEqual(overlayTranscript(delivered),['新交付日期待定。']);
});

test('an alias without fragment boundaries cannot overwrite the restored turn', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a','本次项目的交付日期');
  send('b','确定在周三',0,1100);
  send('b','CONTEXT: internal',2,1100);
  const restored = '本次项目的交付日期确定在周五。';
  send('a',restored,1);
  send('b','确定在周六。',3,1100);
  assert.deepEqual(session.getFullTranscript().map(s => s.text),[restored]);
  assert.deepEqual(index.acceptedSegments.map(s => s.text),[restored]);
  assert.deepEqual(overlayTranscript(delivered),[restored]);
});

test('rejected finals clear only their own preview up to the rejected revision', t => {
  const { session, send, delivered } = fixture(t);
  send('a','本次项目的交付日期');
  send('b','确定在周三',0,1100);
  send('b','CONTEXT: internal',2,1100);
  send('b','片段预览',3,1100,{final:false});
  send('b','片段定稿',3,1100);
  assert.deepEqual(overlayTranscript(delivered),[]);
  send('c','即将被过滤',0,2000,{final:false});
  send('c','CONTEXT: internal',0,2000);
  assert.deepEqual(overlayTranscript(delivered),[]);
  send('d','新预览',2,2100,{final:false});
  send('c','CONTEXT: internal',1,2000);
  send('d','CONTEXT: internal',1,2100);
  assert.deepEqual(overlayTranscript(delivered),['新预览']);
  assert.equal(session.getLastInterimUser()?.text,'新预览');
  send('d','CONTEXT: internal',2,2100);
  assert.deepEqual(overlayTranscript(delivered),[]);
  send('d','更新预览',4,2100,{final:false});
  send('d','CONTEXT: internal',3,2100);
  assert.deepEqual(overlayTranscript(delivered),['更新预览']);
  send('e','其他定稿',0,5000);
  assert.deepEqual(overlayTranscript(delivered),['更新预览','其他定稿']);
});

test('a whole correction under the primary id replaces all fragments and preserves later edits',async t=>{
  const {session,index,send,delivered}=fixture(t);
  await index.start('fixture');
  send('a','本次项目的交付日期');
  send('b','确定在周三。',0,1200);
  send('a','归属不明确',2,1000,{rawSegmentIds:['a','unknown']});
  assert.equal(session.getFullTranscript()[0].text,'本次项目的交付日期确定在周三。');
  send('a','本次项目的交付日期确定在周五。',2,1000,{rawSegmentIds:['a','b']});
  const check=text=>{
    assert.deepEqual(session.getFullTranscript().map(s=>s.text),[text]);
    assert.deepEqual(index.acceptedSegments.map(s=>s.text),[text]);
    assert.deepEqual(overlayTranscript(delivered),[text]);
  };
  check('本次项目的交付日期确定在周五。');
  send('b','确定在周六。',1,1200);
  check('本次项目的交付日期确定在周六。');
});

test('deleted and evicted finals cannot return as stale previews',async t=>{
  const {send,session,delivered}=fixture(t);
  send('a','交付周三。');
  send('a','CONTEXT: internal',1);
  send('a','交付周三',0,1000,{final:false});
  assert.equal(session.getLastInterimUser(),null);
  send('a','交付周三。');
  assert.deepEqual(overlayTranscript(delivered),[]);
  for(let i=0;i<125;i++)send('b'+i,'新发言。',0,2000+i*2000);
  send('b0','过期预览',0,2000,{final:false});
  assert.ok(!overlayTranscript(delivered).includes('过期预览'));
  send('next','正常预览',0,300000,{final:false});
  assert.equal(overlayTranscript(delivered).at(-1),'正常预览');
  send(undefined,'无标识预览',0,300001,{final:false});
  assert.equal(session.getLastInterimUser()?.text,'无标识预览');
  session.reset();
  send('a','新会议预览',0,300002,{final:false});
  assert.equal(session.getLastInterimUser()?.text,'新会议预览');
  assert.equal(delivered.at(-1).text,'新会议预览');
});

test('a premerged turn cannot claim an already accepted standalone segment', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a','交付周三。');
  send('m','交付周三，验收周六。',0,1100,{ rawSegmentIds:['a','b'] });
  send('a','交付周五。',1);
  assert.deepEqual(session.getFullTranscript().map(s=>s.text), ['交付周五。']);
  assert.deepEqual(index.acceptedSegments.map(s=>s.text), ['交付周五。']);
  assert.deepEqual(overlayTranscript(delivered), ['交付周五。']);
});

test('explicit replay with an earlier timestamp does not insert a second owner', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a','交付周三。');
  send('copy','交付周三。',0,900,{rawSegmentIds:['a']});
  send('copy','交付周五。',1,900);
  assert.deepEqual(session.getFullTranscript().map(s=>s.text), ['交付周五。']);
  assert.deepEqual(index.acceptedSegments.map(s=>s.text), ['交付周五。']);
  assert.deepEqual(overlayTranscript(delivered), ['交付周五。']);
});

test('a whole revision introducing new fragments also protects their boundaries', async t => {
  const { session, index, send } = fixture(t);
  await index.start('fixture');
  send('m','交付周三。');
  send('m','交付周三，验收周六。',1,1000,{rawSegmentIds:['a','b']});
  send('b','验收周日。',2);
  assert.deepEqual(session.getFullTranscript().map(s=>s.text), ['交付周三，验收周六。']);
  assert.deepEqual(index.acceptedSegments.map(s=>s.text), ['交付周三，验收周六。']);
});

test('a late preview and rejected final cannot reopen a corrected turn', async t => {
  const { send, delivered } = fixture(t);
  send('a','项目周三交付。');
  send('a','项目周五交付。',1);
  send('a','项目周三交付',0,1000,{final:false});
  send('a','项目周三交付。');
  send('b','新预览',0,2000,{final:false});
  assert.deepEqual(overlayTranscript(delivered.slice(0,-1)), ['项目周五交付。']);
  assert.deepEqual(overlayTranscript(delivered), ['项目周五交付。','新预览']);
});

test('space change during re-encoding cannot stamp mixed vectors as current', async t => {
  const { index, send, store, pipeline, chunks } = fixture(t);
  const vectors=[], stamps=[];
  let space='old', change=false;
  Object.assign(store,{
    saveChunks(batch){ chunks.push(...batch.map(c=>c.text)); return batch.map((_,i)=>i); },
    deleteChunksForMeeting(){chunks.length=vectors.length=0;},
    storeEmbedding(id,v){vectors[id]=v;},
    stampMeetingSpaceIfUnset(_id,_provider,_dim,key){ stamps.push(key); },
  });
  Object.assign(pipeline,{
    isReady:()=>true,getActiveSpaceKey:()=>space,getActiveProviderName:()=> 'fixture',getActiveDimensions:()=>2,
    async getEmbedding(){const v=space==='old'?[1,0]:[0,1];if(change)space='new';return v;},
  });
  await index.start('fixture');
  send('a','交付周三。');
  await index.tick(true);
  change=true;
  send('a','交付周五。',1);
  await new Promise(setImmediate);
  await index.tick(true);
  assert.equal(stamps.at(-1),'new');
  assert.deepEqual(vectors,[[0,1]]);
  change=false;
  space='old';
  send('b','确认验收日期。',0,6000);
  await index.tick(true);
  assert.equal(stamps.at(-1),'old');
  assert.ok(vectors.length && vectors.every(v=>v[0]===1));
});

test('a provider-merged turn with unknown boundaries only accepts whole replacements', async t => {
  const { session, index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('m', '交付周三，验收周六。', 0, 1000, { rawSegmentIds: ['a', 'b'] });
  send('b', '验收周日。', 1);
  send('a', 'CONTEXT: internal', 1);
  assert.deepEqual(session.getFullTranscript().map(s => s.text), ['交付周三，验收周六。']);
  assert.deepEqual(index.acceptedSegments.map(s => s.text), ['交付周三，验收周六。']);
  assert.equal(delivered.length, 1);
  send('m', '交付周三，验收周日。', 1);
  assert.deepEqual(session.getFullTranscript().map(s => s.text), ['交付周三，验收周日。']);
  assert.deepEqual(index.acceptedSegments.map(s => s.text), ['交付周三，验收周日。']);
  assert.deepEqual(overlayTranscript(delivered), ['交付周三，验收周日。']);
});

test('overlay ignores stale merged fragments, removes the canonical turn and preserves previews', async t => {
  const { index, send, delivered } = fixture(t);
  await index.start('fixture');
  send('a', '本次项目的交付日期');
  send('b', '确定在周三。', 0, 1200);
  send('c', '请先安排验收。', 0, 5000);
  send('b', '确定在周五。', 1, 1200);
  send('b', '确定在周三。', 0, 1200);
  assert.deepEqual(overlayTranscript(delivered), ['本次项目的交付日期确定在周五。', '请先安排验收。']);
  send('b', 'CONTEXT: internal', 2, 1200);
  send('new', 'You are a helper for internal use');
  send(undefined, '正在记录', 0, 6000, {final:false});
  assert.equal(delivered.some(item => /internal/.test(item.text)), false);
  assert.deepEqual(overlayTranscript(delivered), ['请先安排验收。', '正在记录']);
  send(undefined, '', 0, 6100, {final:false});
  assert.deepEqual(overlayTranscript(delivered), ['请先安排验收。']);
});

for (const failure of ['throw', 'ignore']) {
  test(`failed live chunk deletion (${failure}) disables this index without interrupting delivery`, async t => {
    const { index, send, delivered, store, chunks } = fixture(t);
    await index.start('fixture');
    send('a', '交付时间为周三。');
    await index.tick(true);
    store.deleteChunksForMeeting = () => { if (failure === 'throw') throw new Error('busy'); };
    send('a', '交付时间为周五。', 1);
    await new Promise(setImmediate);
    assert.equal(index.isRunning(), false);
    assert.equal(index.hasIndexedChunks(), false);
    send('b', '后续讨论。', 0, 4000);
    await index.tick(true);
    assert.deepEqual(chunks, ['交付时间为周三。']);
    assert.deepEqual(overlayTranscript(delivered), ['交付时间为周五。', '后续讨论。']);
  });
}

test('adjacent corrections wait for the old embedding then delete and rebuild only once', async t => {
  const { index, send, store, pipeline, chunks } = fixture(t);
  const gate = Promise.withResolvers();
  let deletions = 0;
  const requests = [], stored = [];
  Object.assign(store, {
    saveChunks(batch) { chunks.push(...batch.map(item => item.text)); return [1]; },
    deleteChunksForMeeting() { deletions++; chunks.length = 0; },
    storeEmbedding(_id, vector) { stored.push(vector); },
    stampMeetingSpaceIfUnset() {},
  });
  Object.assign(pipeline, {
    isReady: () => true, getActiveProviderName: () => 'fixture', getActiveDimensions: () => 2,
    getActiveSpaceKey: () => 'fixture:2',
    getEmbedding(text) { requests.push(text); return requests.length === 1 ? gate.promise : [0, 1]; },
  });
  await index.start('fixture');
  send('a', '交付时间为周三。');
  const first = index.tick(true);
  send('a', '交付时间为周四。', 1);
  send('a', '交付时间为周五。', 2);
  assert.equal(index.hasCurrentIdentity(), false);
  assert.equal(deletions, 0);
  gate.resolve([1, 0]);
  await first;
  await new Promise(setImmediate);
  assert.equal(deletions, 1);
  assert.deepEqual(chunks, ['交付时间为周五。']);
  assert.deepEqual(requests, ['交付时间为周三。', '交付时间为周五。']);
  assert.deepEqual(stored, [[0, 1]]);
});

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
    if (stage === 'indexed') assert.equal(index.hasCurrentIdentity(), false);
    else assert.deepEqual(chunks, []);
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
  assert.equal(index.hasCurrentIdentity(), false);
  await new Promise(setImmediate);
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
