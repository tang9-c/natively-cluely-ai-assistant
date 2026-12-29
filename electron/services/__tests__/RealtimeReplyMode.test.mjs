import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');
const modeFiles = (files, template='sales') => {
  const find = (mode, ids) => files.filter(file => file.modeId === mode.id && (!ids || ids.includes(file.id)));
  return {
    getActiveMode: () => ({id:'a',templateType:template}),
    getContextReferenceFiles: find,
    getContextReferenceFileVersions: find,
  };
};

test('lexical ranking yields after its time slice and stops when aborted',async t=>{
  const {MaterialRagRetriever}=loadReplyModule('electron/services/knowledge/MaterialRagRetriever.ts');
  const retriever=new MaterialRagRetriever(null);
  const controller=new AbortController();
  const chunks=Array(200).fill('产品报价三万元。');
  const sources=[{id:'f',title:'报价',text:chunks.join(''),scope:'mode',chunks}];
  let scored=0;
  t.mock.method(performance,'now',()=>scored / 16);
  retriever.computeCandidateLexicalScore=()=>{ scored++; return 1; };
  setImmediate(()=>controller.abort());
  const result=await retriever.retrieve({query:'产品报价',sources,signal:controller.signal});
  assert.equal(scored,32);
  assert.deepEqual(result.chunks,[]);
});

test('lexical search keeps its existing ranking and real chunk references',async ()=>{
  const content='甲单报价三万。'+'其他说明。'.repeat(210)+'\n更正，甲单报价五万。';
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  const modes=modeFiles([source]);
  const mode=replyMode('a','sales',modes,()=>true);
  await mode.prepareMaterials();
  const results=await mode.materials('三万',new AbortController().signal);
  assert.ok(results.some(s=>s.text.includes('三万')));
  assert.ok(results.every(s=>!s.text.includes('五万')));
  assert.equal(new Set(results.map(s=>s.chunkIndex)).size,results.length);
  const {parseReply}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  const sent=new Map(results.map((s,i)=>['m'+(i+1),s]));
  sent.set('q',{text:'甲单报价多少？'});
  assert.deepEqual(parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',
    reply:results[0].text,sourceIds:['m1']}),sent)?.sourceIds,['m1']);
});

test('long files remain cancellable and each returned chunk can be retrieved by its text',async t=>{
  const content='甲单报价三万。'+'其他说明及注意事项。'.repeat(5000)+'更正，甲单报价五万。';
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  const modes=modeFiles([source]);
  const mode=replyMode('a','sales',modes,()=>true);
  await mode.prepareMaterials();
  const controller=new AbortController();
  let clock=0;
  const tick=t.mock.method(performance,'now',()=>{clock += 2; return clock;});
  setImmediate(()=>controller.abort());
  assert.equal((await mode.materials('三万',controller.signal)).length,0);
  tick.mock.restore();
  await mode.prepareMaterials();
  const results=await mode.materials('三万',new AbortController().signal);
  assert.ok(results.some(s=>s.text.includes('三万')));
  assert.ok((await mode.materials('五万',new AbortController().signal)).some(s=>s.text.includes('五万')));
  source.content='甲单报价六万。';
  source.contentVersion='v2';
  assert.equal(mode.valid(results),false);
});

test('large files reuse their index and honor model scope and file version',async ()=>{
  const unit='甲单报价三万元，交期两周，含税含运。其他说明及注意事项。';
  const content=unit.repeat(Math.ceil(4*1024*1024/unit.length/3));
  assert.ok(Buffer.byteLength(content)>4*1024*1024);
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  let allowed=true;
  const modes=modeFiles([source]);
  const mode=replyMode('a','sales',modes,()=>allowed);
  await mode.prepareMaterials();
  const durations=[];
  let first=[];
  for(let i=0;i<7;i++){
    const start=process.hrtime.bigint();
    const results=await mode.materials('甲单报价',new AbortController().signal);
    const sent=mode.valid([results[0]]);
    durations.push(Number(process.hrtime.bigint()-start)/1e6);
    assert.ok(results.length>0);
    assert.ok(results.some(s=>s.text.includes('甲单报价')));
    assert.equal(sent,true);
    if(i===0) first=results;
  }
  durations.sort((a,b)=>a-b);
  const p95=durations[Math.ceil(durations.length*.95)-1];
  assert.ok(p95<=50,`local preparation p95 ${p95.toFixed(1)} ms`);
  allowed=false;
  assert.deepEqual(await mode.materials('甲单报价',new AbortController().signal),[]);
  assert.equal(mode.valid([first[0]]),false);
  allowed=true;
  // A changed row version suppresses the old chunks and refreshes the same index.
  source.content='新版报价四万元。';
  source.contentVersion='v2';
  assert.deepEqual(await mode.materials('甲单报价',new AbortController().signal),[]);
  await mode.prepareMaterials();
  const next=await mode.materials('新版报价',new AbortController().signal);
  assert.deepEqual(next.map(s=>s.text),['新版报价四万元。']);
  assert.equal(next[0].revision,'v2');
  assert.deepEqual(await mode.materials('三万',new AbortController().signal),[]);
});

test('snapshot versions, mode scope, and settings are checked without reading unchanged bodies',async t=>{
  const file={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。',contentVersion:''};
  const other={...file,modeId:'b',id:'other',content:'产品报价底线两万。'};
  const modes=modeFiles([file,other]);
  let allowed=true;
  const read=t.mock.method(modes,'getContextReferenceFiles');
  const mode=replyMode('a','sales',modes,()=>allowed);
  const query=()=>mode.materials('产品报价',new AbortController().signal);
  await mode.prepareMaterials();
  const [first]=await query();
  assert.equal(first.id,'f');
  assert.equal(first.revision,'');
  assert.equal(mode.valid([first]),true);
  assert.equal(mode.valid([{...first,id:'other'}]),false);
  assert.equal(mode.valid([first,{...first,revision:'stale'}]),false);
  await mode.prepareMaterials();
  assert.equal(read.mock.callCount(),1);

  file.content='产品报价四万元。';
  file.contentVersion='v2';
  assert.equal(mode.valid([first]),false);
  assert.deepEqual(await query(),[]);
  await mode.prepareMaterials();
  assert.equal(read.mock.callCount(),2);
  const [next]=await query();
  assert.equal(next.revision,'v2');
  assert.equal(next.text,file.content);
  assert.ok(mode.valid([next]));
  allowed=false;
  assert.equal(mode.valid([next]),false);
  assert.deepEqual(await query(),[]);
});

test('a cold query never starts or awaits indexing, and mode disposal cancels queued work', async t => {
  const content = '涉水测试上限五米。';
  const file = {modeId: 'a', id: 'f', fileName: '验证资料', content, contentVersion: 'v1'};
  const listeners = new Set();
  let reads = 0;
  const modes = {
    getActiveMode: () => ({id: 'a', templateType: 'general'}),
    getContextReferenceFiles: () => { reads++; return [file]; },
    getContextReferenceFileVersions: () => [file],
    onContextChanged: callback => { listeners.add(callback); return () => listeners.delete(callback); },
  };
  const mode = replyMode('a', 'general', modes, () => true);
  const query = () => mode.materials('涉水测试上限', new AbortController().signal);
  let stop = mode.watch(() => {});
  assert.deepEqual(await query(), []);
  assert.equal(reads, 0);
  stop();
  await new Promise(setImmediate);
  assert.equal(reads, 0);

  stop = mode.watch(() => {});
  t.after(stop);
  await new Promise(setImmediate);
  assert.equal(reads, 1);
  assert.deepEqual((await query()).map(source => source.text), [content]);
  assert.equal(listeners.size, 1);
});
