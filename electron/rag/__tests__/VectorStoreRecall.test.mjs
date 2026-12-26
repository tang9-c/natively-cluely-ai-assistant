import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { loadReplyModule } from '../../services/__tests__/helpers/realtimeReplyRuntime.mjs';

function setup(t) {
  const db=new Database(':memory:');
  t.after(()=>db.close());
  sqliteVec.load(db);
  db.exec(`
    CREATE TABLE meetings(id TEXT PRIMARY KEY, embedding_space TEXT, start_time INTEGER, created_at TEXT, edit_state_json TEXT);
    CREATE TABLE chunks(id INTEGER PRIMARY KEY, meeting_id TEXT, chunk_index INTEGER, speaker TEXT,
      start_timestamp_ms INTEGER, end_timestamp_ms INTEGER, cleaned_text TEXT, token_count INTEGER, embedding BLOB);
    CREATE TABLE chunk_summaries(id INTEGER PRIMARY KEY, meeting_id TEXT, summary_text TEXT, embedding BLOB);
    CREATE VIRTUAL TABLE vec_chunks_768 USING vec0(chunk_id INTEGER PRIMARY KEY, embedding float[768]);
    CREATE VIRTUAL TABLE vec_summaries_768 USING vec0(summary_id INTEGER PRIMARY KEY, embedding float[768]);
  `);
  const {VectorStore}=loadReplyModule('electron/rag/VectorStore.ts',{'../db/DatabaseManager':{}});
  const store=new VectorStore(db,':memory:','');
  assert.equal(store.useNativeVec,true);
  // Use the real worker handler and SQLite extension with a shared in-memory connection.
  let handle, result;
  const paths=[];
  const parentPort={on:(_,listener)=>{handle=listener;},postMessage:message=>{result=message;}};
  loadReplyModule('electron/rag/vectorSearchWorker.ts',{
    worker_threads:{parentPort},'better-sqlite3':function(){return db;}
  });
  store.postToWorker=async message=>{
    paths.push(message.type);
    handle(message);
    if(result.type==='error')throw new Error(result.error);
    return result.data;
  };
  const query=Array(768).fill(0);
  query[0]=1;
  return { db, store, query, paths };
}

test('vector lookup ranks within the requested scope and recovers missing index rows',async t=>{
  const { db, store, query, paths } = setup(t);
  for(let i=1;i<=8;i++){
    const vector=Float32Array.from(query);
    if(i===1){vector[0]=0.96;vector[1]=0.28;}
    const blob=Buffer.from(vector.buffer);
    const space=i<=2?'active':'foreign';
    db.prepare('INSERT INTO meetings(id,embedding_space) VALUES(?,?)').run('m'+i,space);
    db.prepare('INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,?,?,?)').run(i,'m'+i,'record',blob);
    db.prepare('INSERT INTO chunk_summaries VALUES(?,?,?,?)').run(i,'m'+i,'summary',blob);
    db.prepare('INSERT INTO vec_chunks_768 VALUES(?,?)').run(BigInt(i),blob);
    db.prepare('INSERT INTO vec_summaries_768 VALUES(?,?)').run(BigInt(i),blob);
  }
  const search=async meetingId=>(await store.searchSimilar(query,{meetingId,spaceKey:'active',limit:1})).map(c=>c.meetingId);
  const summaries=async ()=>(await store.searchSummaries(query,1,'active')).map(c=>c.meetingId);
  assert.deepEqual(await search('m1'),['m1']);
  assert.deepEqual(await search('m3'),[]);
  assert.deepEqual(await summaries(),['m2']);
  assert.deepEqual(paths,['nativeVecSearch','nativeVecSearch','nativeVecSearchSummaries']);
  paths.length=0;
  db.exec('DELETE FROM vec_chunks_768 WHERE chunk_id=2; DELETE FROM vec_summaries_768 WHERE summary_id=2');
  assert.deepEqual(await search(),['m2']);
  assert.deepEqual(await summaries(),['m2']);
  // Missing vec0 keys must not force all BLOBs back through the main process.
  assert.deepEqual(paths,['nativeVecSearch','nativeVecSearchSummaries']);
  db.exec('DELETE FROM vec_chunks_768; DELETE FROM vec_summaries_768');
  assert.deepEqual(await search('m1'),['m1']);
  assert.deepEqual(await summaries(),['m2']);
});

test('cosine scores, cutoff and ranking agree for legacy vec0, missing indices and JS fallback', async t => {
  const { db, store, query, paths } = setup(t);
  // The distant non-unit vector is the best cosine match, even though L2 ranks it last.
  const vectors = [[0.6, 0.8], [4, 3], [0, 0], [0, 1]];
  for (const [i, pair] of vectors.entries()) {
    const vector = new Float32Array(768);
    vector.set(pair);
    const blob = Buffer.from(vector.buffer);
    const id = i + 1;
    db.prepare('INSERT INTO meetings(id,embedding_space) VALUES(?,?)').run('m'+id, 'active');
    db.prepare('INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,?,?,?)').run(id,'m'+id,'record',blob);
    db.prepare('INSERT INTO chunk_summaries VALUES(?,?,?,?)').run(id,'m'+id,'summary',blob);
    db.prepare('INSERT INTO vec_chunks_768 VALUES(?,?)').run(BigInt(id),blob);
    db.prepare('INSERT INTO vec_summaries_768 VALUES(?,?)').run(BigInt(id),blob);
  }
  db.exec(`
    INSERT INTO meetings(id, embedding_space) VALUES('legacy', 'active');
    INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(5,'legacy','old',zeroblob(1536));
    INSERT INTO chunk_summaries VALUES(5,'legacy','old',zeroblob(1536));
  `);
  const scores = rows => rows.map(row => [row.meetingId, Number(row.similarity.toFixed(6))]);
  async function check() {
    const options = { spaceKey: 'active' };
    assert.deepEqual(scores(await store.searchSimilar(query, options)), [['m2', 0.8], ['m1', 0.6]]);
    assert.deepEqual(scores(await store.searchSimilar(query, { ...options, minSimilarity: 0.8 })), [['m2', 0.8]]);
    assert.deepEqual(scores(await store.searchSimilar(query, { ...options, limit: 1 })), [['m2', 0.8]]);
    assert.deepEqual(scores(await store.searchSimilar(query, { ...options, meetingId: 'm1' })), [['m1', 0.6]]);
    const all = [['m2', 0.8], ['m1', 0.6], ['m3', 0], ['m4', 0]];
    assert.deepEqual(scores(await store.searchSimilar(query, { ...options, minSimilarity: 0 })), all);
    assert.deepEqual(scores(await store.searchSummaries(query, 5, 'active')), all);
  }
  await check();
  assert.ok(paths.every(type => type.startsWith('native')));
  db.exec('DELETE FROM vec_chunks_768 WHERE chunk_id=4; DELETE FROM vec_summaries_768 WHERE summary_id=4');
  await check();
  db.exec(`
    INSERT INTO vec_chunks_768 SELECT id,embedding FROM chunks WHERE id=4;
    INSERT INTO vec_summaries_768 SELECT id,embedding FROM chunk_summaries WHERE id=4;
  `);
  await check();
  store.useNativeVec = false;
  db.pragma('reverse_unordered_selects = ON');
  await check();
});
