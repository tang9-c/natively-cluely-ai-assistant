import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');
const grantFor=(file,revision=1)=>({modeId:file.modeId,revision,
  publish:[{id:file.id,sha256:createHash('sha256').update(file.content).digest('hex')}]});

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

test('authorization does not change the lexical search or promote an unmatched statement',async ()=>{
  const content='甲单报价三万。'+'其他说明。'.repeat(210)+'\n更正，甲单报价五万。';
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source],
    getContextReferenceFileVersions:()=>[{id:source.id,contentVersion:source.contentVersion}],
    getRealtimeReplyGrant:()=>grantFor(source)};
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

test('long authorized files remain cancellable and each returned chunk can be retrieved by its text',async t=>{
  const content='甲单报价三万。'+'其他说明及注意事项。'.repeat(5000)+'更正，甲单报价五万。';
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  const grant=grantFor(source);
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source],
    getContextReferenceFileVersions:()=>[{id:source.id,contentVersion:source.contentVersion}],
    getRealtimeReplyGrant:()=>grant};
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

test('large authorized files reuse a per-version local index and recheck authorization before sending and receipt',async t=>{
  const unit='甲单报价三万元，交期两周，含税含运。其他说明及注意事项。';
  const content=unit.repeat(Math.ceil(4*1024*1024/unit.length/3));
  assert.ok(Buffer.byteLength(content)>4*1024*1024);
  const source={modeId:'a',id:'f',fileName:'报价',content,contentVersion:'v1'};
  let grant=grantFor(source), allowed=true;
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source],
    getContextReferenceFileVersions:()=>[{id:source.id,contentVersion:source.contentVersion}],
    getRealtimeReplyGrant:()=>grant};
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
  // A new published version replaces the cached chunks instead of serving the old text.
  source.content='新版报价四万元。';
  source.contentVersion='v2';
  grant=grantFor(source,2);
  assert.deepEqual(await mode.materials('甲单报价',new AbortController().signal),[]);
  const updated=replyMode('a','sales',modes,()=>true);
  await updated.prepareMaterials();
  const next=await updated.materials('新版报价',new AbortController().signal);
  assert.deepEqual(next.map(s=>s.text),['新版报价四万元。']);
  assert.equal(next[0].revision,2);
  assert.deepEqual(await updated.materials('三万',new AbortController().signal),[]);
});

test('production grants authorize only the current main-process published file version and follow revocations',async ()=>{
  const approved={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。',contentVersion:'v1'};
  const secret={modeId:'a',id:'secret',fileName:'内部',content:'内部报价底线两万。',contentVersion:'v1'};
  const sha=content=>createHash('sha256').update(content).digest('hex');
  let grant,activeId='a';
  const listeners=new Set();
  const modes={
    getActiveMode:()=>({id:activeId,templateType:'sales'}),
    getContextReferenceFiles:()=>[approved,secret],
    getContextReferenceFileVersions:(_mode,ids)=>[approved,secret].filter(file=>ids.includes(file.id)),
    getRealtimeReplyGrant:modeId=>modeId==='a'?grant:undefined,
    onContextChanged:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  };
  const mode=replyMode('a','sales',modes,()=>true);
  const query=()=>mode.materials('产品报价',new AbortController().signal);
  assert.deepEqual(await query(),[]);
  assert.equal(mode.valid([{kind:'reference_files',id:'f',revision:1,text:''}]),false);
  assert.equal(mode.valid(),true);
  activeId='b';assert.equal(mode.valid(),false);activeId='a';

  grant={modeId:'a',revision:1,publish:[{id:'f',sha256:sha(approved.content)}]};
  await mode.prepareMaterials();
  const results=await query();
  assert.deepEqual(results.map(s=>s.id),['f']);
  assert.equal(results[0].revision,1);
  assert.equal(mode.valid([results[0]]),true);
  assert.equal(mode.valid([{...results[0],revision:2}]),false);

  // A changed document no longer matches the fingerprinted publication.
  approved.content+='已更新。';
  approved.contentVersion='v2';
  assert.equal(mode.valid([results[0]]),false);
  assert.deepEqual((await query()).map(row=>row.id),['f']);
  approved.content='产品报价三万元。';
  approved.contentVersion='v3';

  grant={modeId:'a',revision:2,publish:[{id:'f',sha256:sha(approved.content)}]};
  assert.equal(mode.valid([results[0]]),false);
  assert.equal(mode.valid([{...results[0],fingerprint:sha(secret.content)}]),false);
  await mode.prepareMaterials();
  const updated=await query();
  assert.equal(updated[0].revision,2);
  assert.equal(mode.valid([updated[0]]),true);

  // Revoking leaves no authorized source and rejects the previous revision.
  grant={modeId:'a',revision:3,publish:[]};
  assert.equal(mode.valid([updated[0]]),false);
  assert.deepEqual(await query(),[]);

  let invalidated=0;
  const stop=mode.watch(()=>invalidated++);
  for(const listener of listeners) listener('b');
  assert.equal(invalidated,0);
  for(const listener of listeners) listener('a');
  assert.equal(invalidated,1);
  for(const listener of listeners) listener();
  assert.equal(invalidated,2);
  stop();
  for(const listener of listeners) listener('a');
  assert.equal(invalidated,2);

  grant={...grantFor(approved),modeId:'b'};
  assert.equal(mode.valid(results),false);
  assert.deepEqual(await query(),[]);
});

test('a cold query never starts or awaits indexing, and mode disposal cancels queued work', async t => {
  const content = '涉水测试上限五米。';
  const file = {modeId: 'a', id: 'f', fileName: '验证资料', content, contentVersion: 'v1'};
  const sha256 = createHash('sha256').update(content).digest('hex');
  const listeners = new Set();
  let reads = 0;
  const modes = {
    getActiveMode: () => ({id: 'a', templateType: 'general'}),
    getContextReferenceFiles: () => { reads++; return [file]; },
    getRealtimeReplyGrant: () => ({modeId: 'a', revision: 1, publish: [{id: 'f', sha256}]}),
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
