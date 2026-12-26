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

test('the last chunk and first summary use full cosine precision before truncation', async t => {
  const { db, store, paths } = setup(t);
  const query = new Float32Array(384);
  query[0] = 1;
  // sqlite-vec rounds both distances to 0.75. Only the larger id clears 0.25.
  for (let id = 1; id <= 17; id++) {
    const vector = query.slice();
    if (id === 1) vector[1] = 3.872983455657959;
    if (id === 2) vector[1] = 3.87298321723938;
    const blob = Buffer.from(vector.buffer);
    db.prepare("INSERT INTO meetings(id,embedding_space) VALUES(?,'active')").run('m'+id);
    db.prepare('INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,?,?,?)').run(id,'m'+id,'chunk',blob);
    if (id <= 2) db.prepare('INSERT INTO chunk_summaries VALUES(?,?,?,?)').run(id,'m'+id,'summary',blob);
  }
  for (const native of [true, false]) {
    store.useNativeVec = native;
    const chunks = await store.searchSimilar([...query], { spaceKey: 'active', limit: 16 });
    const summaries = await store.searchSummaries([...query], 1, 'active');
    assert.deepEqual([chunks.length, chunks.at(-1)?.id, summaries[0]?.meetingId], [16, 2, 'm2']);
    assert.equal(chunks.at(-1).similarity, summaries[0].similarity);
  }
  assert.deepEqual(paths, ['nativeVecSearch','nativeVecSearchSummaries','searchChunks','searchSummaries']);
});

test('nearly parallel vectors remain ordered even when native float32 distances reverse', async t => {
  const { db, store } = setup(t);
  const query = Array(384).fill(1);
  for (const [id, x] of [[1, 1.00002], [2, 1.00003]]) {
    const vector = Float32Array.from(query);
    vector[0] = x;
    db.prepare("INSERT INTO meetings(id,embedding_space) VALUES(?,'active')").run('m'+id);
    db.prepare('INSERT INTO chunk_summaries VALUES(?,?,?,?)').run(id,'m'+id,'summary',Buffer.from(vector.buffer));
  }
  assert.equal((await store.searchSummaries(query, 1, 'active'))[0].meetingId, 'm1');
});

test('identical nonzero vectors do not each require exact JS rescoring', async t => {
  const {db,store,query}=setup(t);
  db.prepare("INSERT INTO meetings(id,embedding_space) VALUES('m','active')").run();
  query.fill(1);
  const put=db.prepare("INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,'m','same',?)");
  for(let id=1;id<=512;id++)put.run(id,Buffer.from(Float32Array.from(query).buffer));
  let calls=0;
  const register=db.function.bind(db);
  db.function=(name,options,fn)=>register(name,options,function(a,b){calls++;return fn(a,b);});
  const rows=await store.searchSimilar(query,{spaceKey:'active',limit:3});
  assert.deepEqual(rows.map(r=>r.id),[1,2,3]);
  assert.ok(calls<=3, 'exact comparisons: '+calls);
  const outlier=Float32Array.from(query,x=>-x);
  put.run(513,Buffer.from(outlier.buffer));
  calls=0;
  const mixed=await store.searchSimilar(query,{spaceKey:'active',limit:3});
  assert.deepEqual(mixed.map(r=>r.id),[1,2,3]);
  assert.ok(calls<=4, 'one outlier must not rescore every duplicate: '+calls);
  assert.deepEqual((await store.searchSimilar([...outlier],{spaceKey:'active',limit:1})).map(r=>r.id),[513]);
});

test('K+1 outliers do not force rescoring the duplicate population', async t => {
  const {db,store,query} = setup(t);
  db.exec("INSERT INTO meetings(id,embedding_space) VALUES('m','active')");
  query.fill(1);
  const insert = db.prepare("INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,'m','test',?)");
  const same = Buffer.from(Float32Array.from(query).buffer);
  const opposite = Buffer.from(Float32Array.from(query,x=>-x).buffer);
  for (let i=1;i<=512;i++) insert.run(i,same);
  for (let i=513;i<=528;i++) insert.run(i,opposite);
  let calls = 0;
  const register = db.function.bind(db);
  db.function = (name,options,fn) => register(name,options,function(a,b){calls++;return fn(a,b);});
  for (const count of [16,17]) {
    if (count===17) insert.run(529,opposite);
    calls=0;
    const rows = await store.searchSimilar(query,{spaceKey:'active',limit:16});
    assert.deepEqual(rows.map(r=>r.id),Array.from({length:16},(_,i)=>i+1));
    assert.ok(calls<=count+1, count+' exceptions caused '+calls+' scores');
  }
});

test('moving the minority vectors to the beginning or interleaving them preserves bounded scoring', async t => {
  const {db,store,query} = setup(t);
  db.exec("INSERT INTO meetings(id,embedding_space) VALUES('m','active')");
  query.fill(1);
  const insert = db.prepare("INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,'m','test',?)");
  const same = Buffer.from(Float32Array.from(query).buffer);
  const opposite = Buffer.from(Float32Array.from(query,x=>-x).buffer);
  let calls = 0;
  const register = db.function.bind(db);
  db.function = (name,options,fn) => register(name,options,function(a,b){calls++;return fn(a,b);});
  for (const minority of [i=>i<=17,i=>i%30===0,i=>i%2===0]) {
    db.exec('DELETE FROM chunks');
    const expected=[];
    for (let i=1;i<=512;i++) {
      insert.run(i,minority(i)?opposite:same);
      if (!minority(i) && expected.length<16) expected.push(i);
    }
    calls=0;
    const rows = await store.searchSimilar(query,{spaceKey:'active',limit:16});
    assert.deepEqual(rows.map(r=>r.id),expected);
    assert.ok(calls<=18, 'two distinct vectors caused '+calls+' scores');
  }
});

test('duplicate groups preserve ties and fill remaining slots with the next best rows', async t => {
  const { db, store, query } = setup(t);
  db.exec("INSERT INTO meetings(id,embedding_space) VALUES('m','active')");
  query.fill(0);
  query[0] = 1;
  const insert = db.prepare("INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES(?,'m','test',?)");
  const put = (id,x,y) => {
    const v = new Float32Array(query.length);
    v[0]=x; v[1]=y;
    insert.run(id,Buffer.from(v.buffer));
  };
  const ids = async () => (await store.searchSimilar(query,{spaceKey:'active',limit:4,minSimilarity:0})).map(r=>r.id);
  put(1,1,1); put(2,1,1); put(3,1,1); put(4,1,1); put(5,1,0);
  assert.deepEqual(await ids(),[5,1,2,3]);
  put(6,2,0);
  assert.deepEqual(await ids(),[5,6,1,2]);
  db.exec('DELETE FROM chunks');
  put(1,1,1); put(2,1,-1); put(3,1,1); put(4,1,-1); put(5,1,1);
  assert.deepEqual(await ids(),[1,2,3,4]);
});

test('a zero query breaks all ties by id without scoring the whole corpus', async t => {
  const { db, store, query } = setup(t);
  db.exec(`
    INSERT INTO meetings(id,embedding_space) VALUES('m','active'),('other','foreign');
    INSERT INTO chunks(id,meeting_id,cleaned_text,embedding) VALUES
      (1,'other','foreign',zeroblob(3072)), (2,'m','wrong dimensions',zeroblob(1536)),
      (3,'m','first',zeroblob(3072)), (4,'m','last',zeroblob(3072));
  `);
  let comparisons = 0;
  db.function('vec_distance_cosine', (_a, _b) => { comparisons++; return null; });
  const options = { spaceKey: 'active', minSimilarity: 0, limit: 1 };
  const chunks = await store.searchSimilar(query.fill(0), options);
  assert.deepEqual(chunks.map(row => [row.id, row.similarity]), [[3, 0]]);
  assert.equal(comparisons, 0);
});

test('finite non-unit vectors survive float32 norm overflow and underflow', async t => {
  const { db, store } = setup(t);
  for (const [id, x, y] of [[1, 1e20, 0], [2, 1, 1], [3, 1e-25, 2e-25]]) {
    const vector = new Float32Array(384);
    vector.set([x,y]);
    db.prepare("INSERT INTO meetings(id,embedding_space) VALUES(?,'active')").run('m'+id);
    db.prepare('INSERT INTO chunk_summaries VALUES(?,?,?,?)').run(id,'m'+id,'summary',Buffer.from(vector.buffer));
  }
  for (const scale of [1, 1e20, 1e-25]) {
    const query = Array(384).fill(0);
    query[0] = scale;
    const [top] = await store.searchSummaries(query, 1, 'active');
    assert.deepEqual([top.meetingId, top.similarity], ['m1', 1]);
  }
});
