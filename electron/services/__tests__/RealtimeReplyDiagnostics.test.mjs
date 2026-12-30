import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
import { ipcHandler } from './helpers/onboardingRuntime.mjs';

const {RealtimeReplyEngine} = loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
const valid = {shouldRespond:true, evidence:'insufficient', reply:'不公开的澄清', sourceIds:[]};
const silent = {shouldRespond:false, evidence:'not_required', reply:'', sourceIds:[]};
function setup(t, observer) {
  t.mock.timers.enable({apis:['setTimeout','Date'], now:10000});
  const rows=[], events=[], calls=[];
  let allowed=true;
  const engine=new RealtimeReplyEngine({
    now:()=>Date.now(), modeId:'private-mode', sessionGeneration:'private-generation',
    thirdParties:()=>[],materials:async()=>[],allowed:()=>allowed,
    emit:event=>events.push(event),onDiagnostic:observer??(row=>rows.push(row)),
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:(_,options)=>new Promise((resolve,reject)=>calls.push({options,resolve,reject}))},
  });
  const tick=async ms=>{t.mock.timers.tick(ms);await setImmediate();};
  const ask=async id=>{
    engine.onFinal({speaker:'other',text:'私有合同是什么时候到期？',id,revision:1,time:Date.now()});
    await tick(350);
  };
  const respond=async (result=valid)=>{
    calls.at(-1).resolve(typeof result==='string'?result:JSON.stringify(result));
    await tick(0);
    return events.at(-1)?.key;
  };
  t.after(()=>engine.stop());
  return {rows,events,calls,engine,ask,respond,tick,revoke:()=>{allowed=false;}};
}

test('one redacted decision per request separates silence from each protocol rejection',async t=>{
  const {rows,calls,events,engine,ask,respond,tick}=setup(t);
  for(const [input,reason] of [
    [silent,undefined],['private-broken-json','invalid_json'],[{...silent,extra:1},'invalid_shape'],
    [{...silent,evidence:'insufficient'},'invalid_silence'],[{...valid,reply:' '},'empty_reply'],
    [{...valid,sourceIds:['private-source']},'invalid_sources'],[{...valid,evidence:'confirmed'},'invalid_sources'],
  ]){
    await ask(String(calls.length));
    await respond(input);
    await tick(3001);
    assert.equal(rows.length,calls.length);
    const row=rows.at(-1);
    assert.equal(row.requestId,calls.at(-1).options.requestId);
    assert.equal(row.outcome,reason?'protocol_rejected':'silent');
    assert.equal(row.rejection,reason);
    assert.equal(row.validatedMs,350);
  }
  engine.stop();
  assert.equal(rows.length,7);
  assert.equal(events.length,0);
  assert.doesNotMatch(JSON.stringify(rows),/私有|不公开|private/);
});

test('network offsets use the monotonic fetch boundary and preserve independent local stages',async t=>{
  const {engine,calls,rows,tick,ask,respond}=setup(t);
  await ask('private-question');
  const {options}=calls[0];
  // Use the same monotonic epoch as the injected engine clock.
  const start=10000-performance.timeOrigin;
  const r2={queueAt:start+351,dequeuedAt:start+354,fetchAt:start+355,
    headersAt:start+853,firstChunkAt:start+856,bodyEndAt:start+859,parsedAt:start+860,
    status:200,upstreamMs:449,finishReason:'stop',sensitive:'private-header'};
  options.timingSink({requestId:options.requestId,stage:'provider_queue_start',r2});
  await tick(514);
  const key=await respond();
  assert.equal(engine.read({...key,version:99}),null);
  await tick(2);
  assert.ok(engine.read(key));
  await tick(22);
  assert.equal(engine.ack({...key,triggerId:'foreign'}),null);
  assert.ok(engine.ack(key));
  engine.stop();
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.outcome,'acknowledged');
  assert.equal(row.requestId,key.triggerId);
  assert.deepEqual([row.generationStartMs,row.queueMs,row.dequeuedMs,row.sentMs,row.headersMs,
    row.firstChunkMs,row.bodyEndMs,row.parsedMs,row.returnedMs,row.validatedMs,row.showMs,row.readMs,row.ackMs],
    [350,351,354,355,853,856,859,860,864,864,864,866,888]);
  assert.deepEqual([row.upstreamMs,row.status,row.finishReason],[449,200,'stop']);
  assert.doesNotMatch(JSON.stringify(row),/private|私有|不公开/);
});

test('expiry distinguishes no read, no acknowledgement and speaking suppression',async t=>{
  const {engine,rows,ask,respond,tick}=setup(t);
  for(const outcome of ['show_without_read','read_without_ack','speaking']){
    await ask(outcome);
    if(outcome==='speaking')engine.onSelfSpeaking(true);
    const key=await respond();
    if(outcome==='read_without_ack')assert.ok(engine.read(key));
    await tick(2650);
    assert.equal(rows.at(-1)?.outcome,outcome);
    assert.equal(rows.at(-1).endedMs,3000);
    assert.equal(rows.at(-1).ackMs,undefined);
  }
  assert.equal(rows.length,3);
});

test('access loss and a rejected final receipt never count as a successful ack or a new read',async t=>{
  const {engine,rows,ask,respond,revoke}=setup(t);
  await ask('a');
  assert.equal(engine.ack(await respond(),()=>false),null);
  await ask('b');
  const key=await respond();
  revoke();
  assert.equal(engine.ack(key),null);
  engine.stop();
  assert.deepEqual(rows.map(x=>x.outcome),['ack_rejected','access_changed']);
  assert.ok(rows.every(x=>x.ackMs===undefined && x.readMs===undefined));
});

test('an expired ack reaching the main process before its timer is distinct from an absent ack',async t=>{
  const {engine,rows,ask,respond}=setup(t);
  await ask('a');
  const key=await respond();
  assert.ok(engine.read(key));
  t.mock.timers.setTime(13001);
  assert.equal(engine.ack(key),null);
  engine.stop();
  assert.equal(rows.length,1);
  assert.equal(rows[0].outcome,'expired');
  assert.equal(rows[0].ackAttemptMs,3001);
  assert.equal(rows[0].ackMs,undefined);
});

test('hidden overlay IPC attempts are diagnosed without exposing a card or accepting a receipt',async t=>{
  const {engine,rows,ask,respond,tick}=setup(t);
  const overlay={webContents:{},isVisible:()=>false,isMinimized:()=>false,isDestroyed:()=>false};
  const appState={getIsMeetingActive:()=>true,getWindowHelper:()=>({getOverlayWindow:()=>overlay}),getIntelligenceManager:()=>({
    noteHiddenReply:(key,stage)=>engine.noteHiddenReply(key,stage),
    readRealtimeReply:()=>assert.fail('released hidden card'),ackRealtimeReply:()=>assert.fail('accepted hidden ack'),
  })};
  const read=ipcHandler('read-realtime-reply',{appState});
  const ack=ipcHandler('ack-realtime-reply',{appState});
  for (const stage of ['none','read','ack','show']) {
    await ask(stage);
    const key=await respond();
    const event={sender:overlay.webContents};
    if (stage==='show') engine.noteHiddenReply(key,'show');
    assert.equal(await read({sender:{}},key),null);
    assert.equal(await ack(event,{...key,version:0}),false);
    if (stage==='read') assert.equal(await read(event,key),null);
    if (stage==='ack') {
      assert.ok(engine.read(key));
      assert.equal(await ack(event,key),false);
    }
    await tick(2650);
  }
  assert.deepEqual(rows.map(r=>r.outcome),['show_without_read','read_hidden','ack_hidden','show_hidden']);
  assert.equal(rows[1].readMs,350);
  assert.equal(rows[2].ackAttemptMs,350);
  assert.equal(rows[3].ackAttemptMs,undefined);
  assert.ok(rows.every(row=>row.ackMs===undefined));
});

test('cancellation, late provider callbacks, transport exceptions and expiry cannot overwrite a newer decision',async t=>{
  const {engine,calls,rows,tick,ask}=setup(t);
  await ask('a');
  await ask('b');
  calls[0].resolve(JSON.stringify(valid));
  await tick(0);
  calls[0].options.timingSink({requestId:calls[0].options.requestId,r2:{status:200}});
  calls[1].reject(new Error('private-key'));
  await tick(0);
  await ask('c');
  await tick(2650);
  calls[2].resolve(JSON.stringify(silent));
  await tick(0);
  engine.stop();
  assert.deepEqual(rows.map(x=>x.requestId),calls.map(x=>x.options.requestId));
  assert.deepEqual(rows.map(x=>x.outcome),['cancelled','generation_error','expired']);
  assert.ok(rows.every(x=>x.status===undefined && x.sentMs===undefined));
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});

test('disabled or throwing diagnostics never change the reply path',async t=>{
  const {engine,ask,respond,calls}=setup(t,()=>{throw Error('sink unavailable')});
  await ask('a');
  assert.ok(engine.ack(await respond()));
  engine.deps.onDiagnostic=undefined;
  await ask('b');
  assert.equal(calls[1].options.timingSink,undefined);
  assert.ok(engine.ack(await respond()));
});
