import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');

test('aborting a long lexical search stops it before every chunk has been scored',async()=>{
  const {MaterialRagRetriever}=loadReplyModule('electron/services/knowledge/MaterialRagRetriever.ts');
  const retriever=new MaterialRagRetriever(null);
  const controller=new AbortController();
  const chunks=Array(200).fill('产品报价三万元。');
  const sources=[{id:'f',title:'报价',text:chunks.join(''),scope:'mode',chunks}];
  let scored=0;
  retriever.computeCandidateLexicalScore=()=>{ scored++; return 1; };
  setImmediate(()=>controller.abort());
  const result=await retriever.retrieve({query:'产品报价',sources,signal:controller.signal});
  assert.ok(scored>0 && scored<chunks.length);
  assert.deepEqual(result.chunks,[]);
});

test('only explicitly publishable files in this mode and revision can reach local retrieval',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reply-grants-'));
  const file=join(dir,'grants.json');
  const env={CUEUP_R2_GRANTS_FILE:file,CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'};
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approved={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。'};
  const grant={modeId:'a',revision:2,role:'展销顾问',goal:'了解采购需求',terms:['样品'],thirdParties:['小周'],
    publish:[{id:'f',sha256:createHash('sha256').update(approved.content).digest('hex')}]};
  let allowed=true,active='a',reads=0;
  const modes={getActiveMode:()=>({id:active,templateType:'custom'}),getContextReferenceFiles:()=>{
    reads++;return [approved,{...approved,id:'secret',content:'内部报价底线两万。'}];
  }};
  const mode=()=>replyMode('a','custom',modes,()=>allowed);
  const query=m=>m.materials('产品报价',new AbortController().signal);
  assert.deepEqual(await query(mode()),[]);
  writeFileSync(file,JSON.stringify([grant]));
  const bound=mode();
  assert.match(bound.modeId,/展销顾问.*了解采购需求.*样品/);
  assert.deepEqual(bound.thirdParties(),['小周']);
  allowed=false;assert.deepEqual(await query(bound),[]);assert.equal(reads,0);
  allowed=true;
  const results=await query(bound);
  assert.deepEqual(results.map(s=>s.id),['f']);
  assert.equal(results[0].revision,2);
  const before=reads;
  assert.ok(bound.valid([results[0],{...results[0],chunkIndex:1}]));
  assert.equal(reads-before,1);
  assert.equal(bound.valid([{...results[0],revision:1}]),false);
  assert.ok(bound.permitted(results[0]));
  active='b';assert.equal(bound.permitted(results[0]),false);
  active='a';approved.content+='新版本。';assert.equal(bound.permitted(results[0]),false);
  approved.content='产品报价三万元。';
  const revoked=new Promise(resolve=>{const off=bound.watch(()=>{off();resolve(true)});t.after(off);});
  writeFileSync(file,JSON.stringify([{...grant,revision:3}]));
  assert.equal(await Promise.race([revoked,new Promise(resolve=>setTimeout(()=>resolve(false),750).unref())]),true);
  assert.equal(bound.valid(),false);
  assert.equal(bound.permitted(results[0]),false);
  assert.equal(mode().permitted(results[0]),false);
  // An update between reading the grant and subscribing need not produce a stat event.
  let refreshed=0;
  const stop=bound.watch(()=>refreshed++);
  bound.watch(()=>assert.fail('detached watcher refreshed'))();
  await Promise.resolve();
  stop();
  assert.equal(refreshed,1);
  writeFileSync(file,'{');
  assert.deepEqual(await query(mode()),[]);
});

test('authorization does not change the lexical search or promote an unmatched statement',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reply-grants-'));
  const file=join(dir,'grants.json');
  const env={CUEUP_R2_GRANTS_FILE:file,CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'};
  for(const [key,value] of Object.entries(env)){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const content='甲单报价三万。'+'其他说明。'.repeat(210)+'\n更正，甲单报价五万。';
  const source={modeId:'a',id:'f',fileName:'报价',content};
  writeFileSync(file,JSON.stringify([{modeId:'a',revision:1,
    publish:[{id:'f',sha256:createHash('sha256').update(content).digest('hex')}]}]));
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source]};
  const mode=replyMode('a','sales',modes,()=>true);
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
  const source={modeId:'a',id:'f',fileName:'报价',content};
  const grant=JSON.stringify([{modeId:'a',revision:1,
    publish:[{id:'f',sha256:createHash('sha256').update(content).digest('hex')}]}]);
  const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts',{
    'node:fs':{readFileSync:()=>grant},
  });
  for(const [key,value] of Object.entries({CUEUP_R2_GRANTS_FILE:'test',CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'})){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source]};
  const mode=replyMode('a','sales',modes,()=>true);
  const controller=new AbortController();
  setImmediate(()=>controller.abort());
  assert.equal((await mode.materials('三万',controller.signal)).length,0);
  const results=await mode.materials('三万',new AbortController().signal);
  assert.ok(results.some(s=>s.text.includes('三万')));
  assert.ok((await mode.materials('五万',new AbortController().signal)).some(s=>s.text.includes('五万')));
  source.content='甲单报价六万。';
  assert.deepEqual(await mode.materials('三万',new AbortController().signal),[]);
});

test('large authorized files reuse a per-version local index and recheck authorization before sending and receipt',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reply-grants-'));
  const file=join(dir,'grants.json');
  const env={CUEUP_R2_GRANTS_FILE:file,CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'};
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const unit='甲单报价三万元，交期两周，含税含运。其他说明及注意事项。';
  const content=unit.repeat(Math.ceil(4*1024*1024/unit.length/3));
  assert.ok(Buffer.byteLength(content)>4*1024*1024);
  const source={modeId:'a',id:'f',fileName:'报价',content};
  const grant=rev=>({modeId:'a',revision:rev,
    publish:[{id:'f',sha256:createHash('sha256').update(content).digest('hex')}]});
  writeFileSync(file,JSON.stringify([grant(1)]));
  let allowed=true;
  const modes={getActiveMode:()=>({id:'a',templateType:'sales'}),getContextReferenceFiles:()=>[source]};
  const mode=replyMode('a','sales',modes,()=>allowed);
  const durations=[];
  let first=[];
  for(let i=0;i<7;i++){
    const start=process.hrtime.bigint();
    const results=await mode.materials('甲单报价',new AbortController().signal);
    const sent=mode.permitted(results[0]);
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
  assert.equal(mode.permitted(first[0]),false);
  allowed=true;
  // A new published version replaces the cached chunks instead of serving the old text.
  source.content='新版报价四万元。';
  writeFileSync(file,JSON.stringify([{modeId:'a',revision:2,
    publish:[{id:'f',sha256:createHash('sha256').update(source.content).digest('hex')}]}]));
  assert.deepEqual(await mode.materials('甲单报价',new AbortController().signal),[]);
  const updated=replyMode('a','sales',modes,()=>true);
  const next=await updated.materials('新版报价',new AbortController().signal);
  assert.deepEqual(next.map(s=>s.text),['新版报价四万元。']);
  assert.equal(next[0].revision,2);
  assert.deepEqual(await updated.materials('三万',new AbortController().signal),[]);
});

test('local reminders use the actual template and policy, never spoken responses or cloud fallback',()=>{
  const {supportsLocalReminders,localReminderTriggers}=loadReplyModule('electron/services/dynamic-actions/DynamicActionEngine.ts');
  assert.equal(supportsLocalReminders('sales'),false);
  assert.equal(supportsLocalReminders('fde'),false);
  assert.equal(supportsLocalReminders('general'),true);
  assert.equal(supportsLocalReminders('custom'),false);
  const checklist={trigger:{type:'general_summarize',label:'check',answerStyle:{format:'checklist'}}};
  const spoken={trigger:{type:'general_assistance_request',label:'speak'}};
  assert.deepEqual(localReminderTriggers('general',[checklist,spoken]),[checklist]);
  assert.deepEqual(localReminderTriggers('sales',[{trigger:{type:'pricing_request',label:'Quote'}}]),[]);
});

function clearIsolationEnv(t){
  for(const key of ['CUEUP_R2_GRANTS_FILE','CUEUP_R2_ISOLATED','ELECTRON_E2E','ELECTRON_E2E_SKIP_AUDIO_START']){
    const old=process.env[key];
    delete process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
}

test('production grants authorize only the current main-process published file version and follow revocations',async t=>{
  clearIsolationEnv(t);
  const approved={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。'};
  const secret={modeId:'a',id:'secret',fileName:'内部',content:'内部报价底线两万。'};
  const sha=content=>createHash('sha256').update(content).digest('hex');
  let grant,activeId='a';
  const listeners=new Set();
  const modes={
    getActiveMode:()=>({id:activeId,templateType:'sales'}),
    getContextReferenceFiles:()=>[approved,secret],
    getRealtimeReplyGrant:modeId=>modeId==='a'?grant:undefined,
    onContextChanged:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  };
  const mode=replyMode('a','sales',modes,()=>true);
  const query=()=>mode.materials('产品报价',new AbortController().signal);
  assert.deepEqual(await query(),[]);
  assert.equal(mode.permitted({kind:'reference_files',id:'f',revision:1,text:''}),false);
  assert.equal(mode.valid(),true);
  activeId='b';assert.equal(mode.valid(),false);activeId='a';

  grant={modeId:'a',revision:1,publish:[{id:'f',sha256:sha(approved.content)}]};
  const results=await query();
  assert.deepEqual(results.map(s=>s.id),['f']);
  assert.equal(results[0].revision,1);
  assert.equal(mode.permitted(results[0]),true);
  assert.equal(mode.valid([{...results[0],revision:2}]),false);

  // A changed document no longer matches the fingerprinted publication.
  approved.content+='已更新。';
  assert.equal(mode.permitted(results[0]),false);
  assert.deepEqual(await query(),[]);
  approved.content='产品报价三万元。';

  grant={modeId:'a',revision:2,publish:[{id:'f',sha256:sha(approved.content)}]};
  assert.equal(mode.permitted(results[0]),false);
  const updated=await query();
  assert.equal(updated[0].revision,2);
  assert.equal(mode.permitted(updated[0]),true);

  // Revoking leaves no authorized source and rejects the previous revision.
  grant={modeId:'a',revision:3,publish:[]};
  assert.equal(mode.permitted(updated[0]),false);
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

  // Untrusted or malformed grants cannot authorize anything.
  for(const bad of [
    {modeId:'b',revision:2,publish:[{id:'f',sha256:sha(approved.content)}]},
    {modeId:'a',revision:2,publish:[{id:'f',sha256:sha(approved.content)},{id:'f',sha256:sha(approved.content)}]},
    {modeId:'a',revision:0,publish:[{id:'f',sha256:sha(approved.content)}]},
    {modeId:'a',revision:'2',publish:[{id:'f',sha256:sha(approved.content)}]},
  ]){
    grant=bad;
    assert.deepEqual(await query(),[]);
  }
});

test('isolation fixture grants take precedence over the production grant store',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reply-grants-'));
  const file=join(dir,'grants.json');
  const env={CUEUP_R2_GRANTS_FILE:file,CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'};
  for(const [key,value] of Object.entries(env)){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approved={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。'};
  const other={modeId:'a',id:'other',fileName:'其他',content:'其他内部资料。'};
  writeFileSync(file,JSON.stringify([{modeId:'a',revision:1,role:'隔离',
    publish:[{id:'f',sha256:createHash('sha256').update(approved.content).digest('hex')}]}]));
  let formalCalls=0;
  const modes={
    getActiveMode:()=>({id:'a',templateType:'sales'}),
    getContextReferenceFiles:()=>[approved,other],
    getRealtimeReplyGrant:()=>{formalCalls++;return {modeId:'a',revision:9,
      publish:[{id:'other',sha256:createHash('sha256').update(other.content).digest('hex')}]};},
  };
  const mode=replyMode('a','sales',modes,()=>true);
  const results=await mode.materials('产品',new AbortController().signal);
  assert.deepEqual(results.map(s=>s.id),['f']);
  assert.equal(results[0].revision,1);
  assert.equal(formalCalls,0);
});
