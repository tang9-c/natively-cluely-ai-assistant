import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {LocalEmbeddingRuntime}=loadReplyModule('electron/rag/LocalEmbeddingRuntime.ts');
test('isolates spaces, shares busy workers, cools down on failure and recovers',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const workers=[];
  const runtime=new LocalEmbeddingRuntime(()=>{
    const worker=new EventEmitter();
    worker.send=({id})=>{worker.done=()=>worker.emit('message',{id,vectors:[[1]]})};
    worker.kill=()=>worker.dead=true;
    workers.push(worker);
    return worker;
  },100);
  const a=runtime.acquire('a',[]),b=runtime.acquire('a',[]),c=runtime.acquire('b',[]);
  const ready=Promise.all([a.warm(),b.warm(),c.warm()]);
  assert.equal(workers.length,2);
  workers.forEach(w=>w.done());
  await ready;
  const result=b.embedBatch(['test']);
  a.release();
  t.mock.timers.tick(150);
  assert.ok(workers[1].dead && !workers[0].dead);
  workers[0].done();
  assert.deepEqual(await result,[[1]]);
  t.mock.timers.tick(100);
  assert.ok(workers[0].dead);
  const fail=b.warm();
  workers[2].emit('exit',1);
  await assert.rejects(fail);
  await assert.rejects(b.warm());
  assert.equal(workers.length,3);
  t.mock.timers.tick(31000);
  const recovery=b.warm();workers[3].done();await recovery;
  b.release();c.release();
  assert.ok(workers[3].dead);
});

test('warm refreshes the idle deadline, a single worker serves concurrent recovery',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1});
  const workers=[];
  const runtime=new LocalEmbeddingRuntime(()=>{
    const w=new EventEmitter();
    w.kill=()=>w.dead=true;
    w.send=({id})=>queueMicrotask(()=>w.emit('message',{id,vectors:[[1]]}));
    workers.push(w);return w;
  },180000);
  const a=runtime.acquire('local',[]),b=runtime.acquire('local',[]);
  await a.warm();
  t.mock.timers.tick(179999);await b.warm();t.mock.timers.tick(1);
  assert.equal(b.isReady(),true);
  t.mock.timers.tick(179999);assert.ok(workers[0].dead);
  await Promise.all([a.embedBatch(['a']),b.embedBatch(['b'])]);
  assert.equal(workers.length,2);a.release();assert.equal(b.isReady(),true);b.release();
  assert.ok(workers[1].dead);
});

test('last release cancels loading, ignored late errors cannot stop a replacement',async()=>{
  const workers=[];
  const runtime=new LocalEmbeddingRuntime(()=>{
    const w=new EventEmitter();
    w.kill=()=>w.dead=true;
    w.send=({id})=>w.finish=()=>w.emit('message',{id,vectors:[]});
    workers.push(w);return w;
  });
  const lease=runtime.acquire('local',[]);
  const pending=lease.warm();
  lease.release();
  if (!workers[0].dead) workers[0].finish();
  await assert.rejects(pending);
  assert.ok(workers[0].dead);
  const next=runtime.acquire('local',[]);
  const ready=next.warm();
  workers[0].finish();workers[0].emit('exit',1);
  workers[1].finish();await ready;
  assert.equal(next.isReady(),true);next.release();
});

test('packaged local provider shares one load with RAG, never recursively leases in a worker',async()=>{
  let loads=0,stops=0;
  const runtime=new LocalEmbeddingRuntime(()=>{
    loads++;
    const worker=new EventEmitter();
    worker.send=({id})=>queueMicrotask(()=>worker.emit('message',{id,vectors:[[1]]}));
    worker.kill=()=>stops++;
    return worker;
  });
  const {LocalEmbeddingProvider}=loadReplyModule('electron/rag/providers/LocalEmbeddingProvider.ts',{
    electron:{app:{getPath:()=>'/tmp',getAppPath:()=>'/fixtures',isPackaged:true}},
    '../LocalEmbeddingRuntime':{localEmbeddingRuntime:runtime},
    '../../services/telemetry/TelemetryService':{},
  });
  const original=process.resourcesPath;
  if (!original) process.resourcesPath='/fixtures';
  try {
    const a=new LocalEmbeddingProvider(), b=new LocalEmbeddingProvider();
    assert.ok(a.lease && b.lease);
    assert.equal(new LocalEmbeddingProvider([]).lease,undefined);
    await Promise.all([a.isAvailable(),b.isAvailable()]);
    assert.equal(loads,1);
    a.release();
    assert.deepEqual(await b.embed('合成文档'),[1]);
    assert.equal(stops,0);
    b.release();assert.equal(stops,1);
  } finally {if (!original) delete process.resourcesPath;}
});

test('pipeline returns shared owner exactly once on dispose',()=>{
  const {EmbeddingPipeline}=loadReplyModule('electron/rag/EmbeddingPipeline.ts',{
    './EmbeddingProviderResolver':{},'./providers/LocalEmbeddingProvider':{},
  });
  const p=new EmbeddingPipeline({},{});let n=0;
  p.provider=p.fallbackProvider={name:'local',release(){n++}};
  p.dispose();p.dispose();assert.equal(n,1);
});

test('packaged main and standalone RAG module resolve the same worker beside packaged dependencies',()=>{
  const {localWorkerPath}=loadReplyModule('electron/rag/LocalEmbeddingRuntime.ts');
  const target='/bundle/app.asar/dist-electron/electron/rag/localEmbeddingWorker.js';
  for(const suffix of ['','/rag']) assert.equal(localWorkerPath('/bundle/app.asar/dist-electron/electron'+suffix).replaceAll('\\','/').replace(/^[A-Z]:/,''),target);
});
