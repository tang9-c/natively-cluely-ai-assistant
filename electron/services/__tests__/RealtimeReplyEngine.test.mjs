import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
const turn = (text,id=text) => ({text,id,time:Date.now(),speaker:'other',revision:1});
const answer = JSON.stringify({shouldRespond:true,evidence:'not_required',reply:'最多能放多少箱？',sourceIds:[]});
function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const requests=[], events=[];
  let allowed=true;
  const engine=new RealtimeReplyEngine({
    modeId:'sales',sessionGeneration:'one',thirdParties:()=>[],allowed:()=>allowed,
    emit:event=>events.push(event),materials:async()=>[],
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:(prompt,opts)=>new Promise((resolve,reject)=>requests.push({prompt,opts,resolve,reject}))},
  });
  return {engine,requests,events,revoke(){allowed=false},async tick(ms){t.mock.timers.tick(ms);await setImmediate()}};
}
test('merge, single attempt and ack once',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('冷库小'));engine.onFinal(turn('放不下'));
  await tick(349);assert.equal(requests.length,0);await tick(1);
  assert.equal(requests.length,1);assert.equal(requests[0].opts.providerStrategy,'selected_model_only');
  assert.match(requests[0].prompt,/冷库小/);
  requests[0].resolve(answer);await tick(0);
  const key=events[0].key;assert.equal(events[0].card,undefined);assert.ok(engine.read(key));
  assert.equal(engine.ack({...key,sessionGeneration:'other'}),null);
  assert.equal(engine.ack(key).reply,'最多能放多少箱？');
  assert.equal(engine.ack(key),null);
  await tick(3500);assert.equal(events.length,1);engine.stop();assert.equal(events[1].type,'retract');
});
test('one pending request, no stale results or retry',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('一个问题？'));await tick(350);
  engine.onFinal(turn('第二个？'));engine.onFinal(turn('最后一个？'));await tick(500);
  assert.equal(requests.length,1);assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);await tick(0);await tick(0);
  assert.equal(requests.length,2);assert.match(requests[1].prompt,/最后一个/);
  requests[1].reject(new Error());await tick(3100);
  assert.equal(requests.length,2);assert.equal(events.length,0);
});
test('revoke, stop, self answer or expiry suppresses late replies',async t=>{
  const {engine,requests,events,revoke,tick}=fixture(t);
  engine.onFinal(turn('能放几箱？'));await tick(350);
  engine.onSelfSpeaking(true);requests[0].resolve(answer);await tick(0);
  assert.equal(events.length,0);
  engine.onFinal({...turn('可以放三箱'),speaker:'me'});await tick(0);
  engine.onFinal(turn('能否换货？'));await tick(350);revoke();
  requests[1].resolve(answer);await tick(0);engine.stop();await tick(3000);
  assert.equal(events.length,0);
});
test('revocation before ack and timeout',async t=>{
  const {engine,requests,events,revoke,tick}=fixture(t);
  engine.onFinal(turn('一个问题？'));await tick(350);await tick(2650);
  assert.ok(requests[0].opts.abortSignal.aborted);requests[0].resolve(answer);await tick(0);
  assert.equal(events.length,0);
  engine.onFinal(turn('新问题？'));await tick(350);requests[1].resolve(answer);await tick(0);
  revoke();assert.equal(engine.read(events[0].key),null);assert.equal(engine.ack(events[0].key),null);
});

test('withdrawal removes stale evidence, and self speech does not block later turns',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal({...turn('原定单价九万。'),speaker:'me'});
  engine.onFinal({...turn('撤回刚才的说法。'),speaker:'me'});
  engine.onSelfSpeaking(true);
  engine.onFinal(turn('能放几箱？'));await tick(350);
  assert.doesNotMatch(requests[0].prompt,/九万/);
  requests[0].resolve(answer);await tick(0);
  assert.equal(events.length,0);
  await tick(3000);
  engine.onFinal(turn('那库房怎么安排？'));await tick(350);
  requests[1].resolve(answer);await tick(0);
  assert.equal(events.length,1);
});

test('withdrawn source cannot return via late updates after 1801 turns',async t=>{
  const {engine,requests,tick}=fixture(t);
  const original={...turn('乙单报价三万。','price'),speaker:'me'};
  engine.onFinal(original);
  engine.onFinal({...turn('撤回刚才的报价。'),speaker:'me'});
  for(let i=2;i<1801;i++) engine.onFinal({...turn('排班记录',String(i)),speaker:'me'});
  engine.onFinal(original);
  engine.onFinal(turn('乙单报价多少？'));await tick(350);
  assert.doesNotMatch(requests[0].prompt,/三万/);
  engine.stop();
});

test('reference permission change invalidates pending displays',()=>{
  const {SettingsManager}=loadReplyModule('electron/services/SettingsManager.ts',{electron:{app:{}}});
  const settings=Object.create(SettingsManager.prototype);
  const events=[];
  Object.assign(settings,{settings:{},configurationListeners:new Set(),saveSettings:()=>{}});
  settings.onConfigurationChanged(target=>events.push(target));
  settings.patchProviderDataScopes({reference_files:false});
  assert.deepEqual(events,['ai']);
});

test('actual tracker compaction retains original corrections in the meeting index',async t=>{
  const {SessionTracker}=loadReplyModule('electron/SessionTracker.ts',{'./llm':{}});
  const tracker=new SessionTracker();
  tracker.setRecapLLM({generate:async()=> '压缩标记'});
  const {engine,requests,tick}=fixture(t);
  for(let i=0;i<1801;i++){
    const text=['南区班车原定九点。','更正，南区班车改到十点。'][i] ?? '合成旁白'+i;
    const {segment}=tracker.handleTranscript({speaker:i%2?'interviewer':'user',timestamp:i*10000,text,final:true});
    engine.onFinal({id:segment.segmentId,text:segment.text,revision:1,time:segment.timestamp,speaker:'me'});
  }
  await tick(0);
  assert.equal(tracker.getFullTranscript().length,1301);
  engine.onFinal(turn('南区班车几点？'));await tick(350);
  assert.match(requests[0].prompt,/南区班车改到十点/);
  assert.doesNotMatch(requests[0].prompt,/压缩标记/);
  engine.stop();
});

test('recheck reference file version between notification and read',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  let revision=1;
  engine.deps.materials=async()=>[{id:'allowed',text:'场馆东门开放。',kind:'reference_files',revision}];
  engine.deps.allowed=s=>s.kind!=='reference_files'||s.revision===revision;
  engine.onFinal(turn('场馆东门开放吗？'));await tick(350);
  requests[0].resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:'场馆东门开放。',sourceIds:['m1']}));
  await tick(0);
  assert.ok(engine.read(events[0].key));
  revision++;
  assert.equal(engine.read(events[0].key),null);
  assert.equal(engine.ack(events[0].key),null);
  engine.stop();
});

test('self-answer cancels the pending question but a new question still waits 350 ms',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('几号发货？'));await tick(349);
  engine.onFinal(turn('单子上写着，我看到了。'));await tick(351);
  assert.equal(requests.length,0);
  engine.onFinal(turn('我看到了新报价，运费怎么算？'));await tick(349);
  assert.equal(requests.length,0);await tick(1);
  assert.equal(requests.length,1);
  assert.match(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,/运费怎么算/);
  engine.stop();
});

test('self-answer aborts in-flight work and rejects a late result',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('仓库够用吗？'));await tick(350);
  engine.onFinal(turn('我看到了。'));
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);await tick(350);
  assert.deepEqual(events,[]);
  engine.stop();
});

test('self-answer clears a held reply and retracts a visible or acknowledged card once',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  for (const state of ['held','visible','acknowledged']) {
    engine.onFinal(turn('还有空位吗？',state));await tick(350);
    if(state==='held') engine.onSelfSpeaking(true);
    requests.at(-1).resolve(answer);await tick(0);
    const key=events[0]?.key;
    if(state==='acknowledged') assert.ok(engine.ack(key));
    engine.onFinal(turn('我看到了。','resolved-'+state));
    engine.onSelfSpeaking(false);await tick(350);
    if(state==='held') assert.deepEqual(events,[]);
    else {
      assert.deepEqual(events.map(e=>e.type),['show','retract']);
      assert.deepEqual(events[1].key,key);
      assert.equal(engine.read(key),null);
      assert.equal(engine.ack(key),null);
    }
    events.length=0;
  }
  engine.stop();
});

test('ordinary acknowledgments keep pending work, explicit dismissal cancels it',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('剩余库存多少？'));engine.onFinal(turn('嗯。'));await tick(350);
  assert.equal(requests.length,1);
  engine.onFinal(turn('这题不必回应。'));
  assert.ok(requests[0].opts.abortSignal.aborted);
  engine.stop();
});
