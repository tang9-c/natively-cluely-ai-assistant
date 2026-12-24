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
  const key=events[0].card;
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
  revoke();assert.equal(engine.ack(events[0].card),null);
});
