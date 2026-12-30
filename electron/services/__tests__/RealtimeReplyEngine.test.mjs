import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
const turn = (text,id=text) => ({text,id,time:Date.now(),speaker:'other',revision:1});
const answer = JSON.stringify({shouldRespond:true,evidence:'not_required',reply:'最多能放多少箱？',sourceIds:[]});
const silence = JSON.stringify({shouldRespond:false,evidence:'not_required',reply:'',sourceIds:[]});
function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const requests=[], events=[];
  let allowed=true;
  const engine=new RealtimeReplyEngine({
    modeId:'sales',sessionGeneration:'one',allowed:()=>allowed,
    emit:event=>events.push(event),materials:async()=>[],
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:(prompt,opts)=>{
        if (!opts.canSend()) return Promise.reject(new Error('send denied'));
        assert.ok(opts.claimDispatch());
        return new Promise((resolve,reject)=>requests.push({prompt,opts,resolve,reject}));
      }},
  });
  return {engine,requests,events,revoke(){allowed=false},async tick(ms){t.mock.timers.tick(ms);await setImmediate()}};
}

test('the model can paraphrase several sources and ask a contextual question without fixed wording',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  for (const [id,text,time] of [
    ['service','故障工单约定一小时内响应。',800],
    ['recovery','恢复时限要等排障后再确定。',900],
  ]) engine.onFinal({...turn(text,id),speaker:'me',time});
  engine.onFinal(turn('你们保证一小时内修复吗？','q1'));
  await tick(350);
  assert.equal(requests.length,1);
  const fact='我们会在一小时内响应，修复时间需要等排障后确定。';
  requests[0].resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:fact,sourceIds:['s1','s2']}));
  await tick(0);
  const first=events.at(-1).key;
  assert.equal(engine.read(first).reply,fact);
  assert.deepEqual(engine.ack(first).sources.map(source=>source.id),['service','recovery']);
  engine.onFinal(turn('这会影响夜间切换吗？','q2'));
  await tick(350);
  assert.equal(requests.length,2);
  const question='夜间切换允许中断多长时间？';
  requests[1].resolve(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:question,sourceIds:[]}));
  await tick(0);
  assert.equal(engine.ack(events.at(-1).key).reply,question);
  assert.equal(requests.length,2);
});

test('ranked matches keep their slots and spare room preserves the turn across the recent boundary',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const history=[
    ...['东','西','南','甲','乙'].map(hall=>hall+'馆报价六万。'),
    '北馆报价八万。','更正，北馆报价改为三万。',
    ...Array.from({length:5},(_,i)=>'无关说明'+i),
  ];
  for (const [i,text] of history.entries()) engine.onFinal({...turn(text,'h'+i),speaker:'me',time:500+i});
  engine.onFinal(turn('北馆现在多少钱？'));
  await tick(350);
  assert.equal(requests.length,1);
  const sent=Object.values(JSON.parse(requests[0].prompt.split('\n').at(-1)).history).map(t=>t.text);
  assert.deepEqual(sent,history);
});

test('late context inside the sent time range retracts the card without parsing the utterance',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal({...turn('我方已批准派车。','approval'),speaker:'me',time:100});
  for(let i=0;i<15;i++){
    engine.onFinal({...turn('议程说明'+i,'note'+i),speaker:'me',time:200+i});
  }
  engine.onFinal(turn('派车已经批准了吗？','q'));
  await tick(350);
  assert.equal(requests.length,1);
  assert.match(requests[0].prompt,/已批准派车/);
  requests[0].resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:'派车已经批准。',sourceIds:['s1']}));
  await tick(0);
  const key=events.at(-1).key;
  assert.ok(engine.read(key));
  engine.onFinal({...turn('这项安排还得再商量。','late'),speaker:'me',time:101,historical:true});
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.read(key),null);
  assert.equal(engine.ack(key,()=>assert.fail('unusable card must not be recorded')),null);
  await tick(350);
  assert.equal(requests.length,1);
});

for(const [name,history,question] of [
  ['merged revocation',['我方已批准派车。','再补充一点。派车的批准已撤销。'],'我方已批的项目有哪些？'],
  ['correction predecessor',['我方已批准派车。','更正，已定安排是周三集合。','派车的批准已撤销。'],'目前有哪些已定安排？'],
]){
  test(name+' keeps the withdrawal in the actual request',async t=>{
    const {engine,requests,tick}=fixture(t);
    t.after(()=>engine.stop());
    const turns=[...history,...Array(6).fill('继续讨论日程。')];
    turns.forEach((text,i)=>engine.onFinal({...turn(text,String(i)),speaker:'me',time:i}));
    engine.onFinal(turn(question));
    await tick(350);
    assert.equal(requests.length,1);
    const sent=JSON.parse(requests[0].prompt.split('\n').at(-1)).history;
    assert.deepEqual(Object.values(sent).map(t=>t.text),turns);
    requests[0].resolve(answer);
    await tick(0);
  });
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
  await tick(3500);assert.deepEqual(events.map(event=>event.type),['show','retract']);engine.stop();assert.equal(events.length,2);
});
test('an acknowledged reply retracts at the original deadline and keeps its record',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('冷库小'));
  await tick(350);
  requests[0].resolve(answer);await tick(0);
  const key=events[0].key;
  const recorded=[];
  assert.equal(engine.ack(key,item=>{recorded.push(item);return true}).reply,'最多能放多少箱？');
  assert.deepEqual(recorded.map(item=>item.shownAt),[1350]);
  assert.equal(events.length,1);
  await tick(2649);
  assert.deepEqual(events.map(event=>event.type),['show']);
  await tick(1);
  assert.deepEqual(events.map(event=>event.type),['show','retract']);
  assert.deepEqual(events[1].key,key);
  assert.equal(engine.read(key),null);
  assert.equal(engine.ack(key),null);
  engine.stop();
  assert.equal(events.length,2);
});
test('a direct question without evidence requests a clarification and accepts it in one pass',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal({...turn('试饮杯用白瓷。','background'),speaker:'me',time:500});
  const question=turn('你们能确认试饮杯的容量吗？','question');
  engine.onFinal(question);
  await tick(350);
  const {prompt,resolve}=requests[0];
  const data=JSON.parse(prompt.split('\n').at(-1));
  assert.equal(data.q,question.text);
  assert.equal(data.history.s1.text,'试饮杯用白瓷。');
  assert.match(prompt,/明确问我方.*缺依据.*shouldRespond=true.*evidence=insufficient/u);
  const reply='容量还需确认。';
  resolve(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]}));
  await tick(0);
  assert.equal(engine.read(events[0].key).reply,reply);
  assert.equal(engine.ack(events[0].key).reply,reply);
  assert.equal(requests.length,1);
});
test('record the actual retrieval path and digest of the context sent under the same request ID',async t=>{
  const {engine,requests,tick}=fixture(t);
  const samples=[];
  engine.deps.onRetrieval=sample=>samples.push(sample);
  engine.onFinal(turn('上车时间定了吗？'));
  await tick(350);
  const {opts,prompt}=requests[0];
  assert.deepEqual(samples,[{requestId:opts.requestId,actualPath:'bm25',
    contextDigest:createHash('sha256').update(prompt.split('\n').at(-1)).digest('hex')}]);
  engine.stop();
});

test('a newer final replaces the pending turn and the model can stay silent',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('仓库能放多少箱？'));
  await tick(200);
  engine.onFinal(turn('请看下一页。'));
  await tick(349);
  assert.equal(requests.length,0);
  await tick(1);
  const sent=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.equal(sent.q,'请看下一页。');
  assert.equal(sent.history.s1.text,'仓库能放多少箱？');
  requests[0].resolve(silence);
  await tick(350);
  assert.deepEqual(events,[]);
  assert.equal(requests.length,1);
});

test('keep both historical turns; a newly received retraction of sent context cancels stale output',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('老问题是什么？','old'));
  await tick(100);
  const withdrawnAt=Date.now();
  await tick(100);
  engine.onFinal(turn('冷库能收几箱？','live'));
  engine.onFinal({...turn('撤回上一条。','withdraw-old'),time:withdrawnAt});
  assert.equal(engine.index.get('old').text,'老问题是什么？');
  await tick(350);
  assert.match(requests[0].prompt,/老问题.*撤回上一条/);
  engine.onFinal({...turn('撤回上一条。','withdraw-extra'),time:withdrawnAt});
  assert.ok(requests[0].opts.abortSignal.aborted);
  assert.ok(engine.index.get('live'));
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(requests.length,1);
  assert.deepEqual(events,[]);
  engine.stop();
});

test('presentation instructions containing an implicit request reach the model intact',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const text='我先念一下评分标准，再请贵方说明交付日期。';
  engine.onFinal(turn(text));
  await tick(350);
  assert.equal(requests.length,1);
  assert.equal(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,text);
});

test('late self speech preserves the current question while a live self final retracts it',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  for(let i=0;i<6;i++) engine.onFinal({...turn('先前说明'+i),speaker:'me',time:500+i});
  engine.onFinal(turn('上车时间确定了吗？'));
  await tick(350);
  engine.onFinal({...turn('上一轮已经说过了。'),speaker:'me',time:100});
  assert.equal(requests[0].opts.abortSignal.aborted,false);
  requests[0].resolve(answer);
  await tick(0);
  assert.ok(engine.ack(events[0].key));
  engine.onFinal({...turn('好的。'),speaker:'me'});
  assert.deepEqual(events.map(event=>event.type),['show','retract']);
  await tick(350);
  assert.equal(requests.length,1);
});

test('late self identity revisions still invalidate the original question',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  const q=turn('车票还有吗？');
  engine.onFinal(q);
  await tick(350);
  engine.onFinal({...q,revision:2,speaker:'me',finalizedAt:Date.now()-3100});
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(events.length,0);
  engine.stop();
});

test('an old final is indexed but cannot replace a live request or renew its deadline',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  // A genuinely unrelated backfill falls outside the six-turn input window.
  for(let i=0;i<6;i++)engine.onFinal({...turn('先前说明'+i),speaker:'me',time:500+i});
  engine.onFinal(turn('库存够吗？'));
  await tick(350);
  engine.onFinal({...turn('仓储价格是多少？'),time:Date.now()-5100});
  assert.equal(requests[0].opts.abortSignal.aborted,false);
  assert.ok(engine.index.get('仓储价格是多少？'));
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(requests.length,1);
  assert.ok(engine.ack(events[0].key));
  engine.onFinal({...turn('还能再放多少？'),time:Date.now()-2750});
  await tick(350);
  assert.equal(requests.length,1);
  const final=Date.now()-900;
  engine.onFinal({...turn('西仓容量多少？'),time:final-4000,finalizedAt:final});
  await tick(350);
  assert.equal(requests.length,2);
  assert.equal(requests[1].opts.totalTimeoutMs,1750);
  await tick(1750);
  assert.ok(requests[1].opts.abortSignal.aborted);
  requests[1].resolve(answer);
  await tick(0);
  assert.equal(events.filter(e=>e.type==='show').length,1);
  engine.stop();
});

test('late unrelated edits keep the current question and its original deadline',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal({...turn('彩排在午后。','old'),time:100});
  for(let i=0;i<12;i++) engine.onFinal({...turn('休息。','h'+i),speaker:'me'});
  engine.onFinal(turn('仓库能放几箱？','live'));
  await tick(180);
  engine.onFinal({...turn('把刚才的彩排取消了。'),time:101});
  await tick(169);
  assert.equal(requests.length,0);
  await tick(1);
  assert.equal(requests.length,1);
  assert.equal(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,'仓库能放几箱？');
  engine.onFinal({...turn('场地布置完成。','old'),revision:2,time:100,finalizedAt:Date.now()});
  assert.equal(requests[0].opts.abortSignal.aborted,false);
  requests[0].resolve(answer);
  await tick(0);
  assert.equal(engine.ack(events[0].key).question.id,'live');
  await tick(2650);
  assert.deepEqual(events.map(event=>event.type),['show','retract']);
  assert.equal(requests.length,1);
});

test('late revisions to sent evidence still cancel the request',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal({...turn('货架最多放五箱。','old'),time:100,speaker:'me'});
  engine.onFinal(turn('仓库能放几箱？','live'));
  await tick(350);
  assert.match(requests[0].prompt,/五箱/);
  engine.onFinal({...turn('货架最多放三箱。','old'),revision:2,time:100,speaker:'me'});
  assert.equal(requests[0].opts.abortSignal.aborted,true);
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(events.length,0);
  engine.stop();
});

test('a late revision invalidates a stale answer without triggering a new request',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('仓库够用吗？','q'));
  await tick(350);
  engine.onFinal({...turn('仓库够用吗？已经确认了。','q'),revision:2,finalizedAt:Date.now()-3000});
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(requests.length,1);
  assert.deepEqual(events,[]);
  engine.stop();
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

test('withdrawal preserves the original evidence with its retraction, and self speech does not block later turns',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal({...turn('原定单价九万。'),speaker:'me'});
  engine.onFinal({...turn('撤回刚才的说法。'),speaker:'me'});
  engine.onSelfSpeaking(true);
  engine.onFinal(turn('能放几箱？'));await tick(350);
  assert.match(requests[0].prompt,/九万.*撤回刚才的说法/);
  requests[0].resolve(answer);await tick(0);
  assert.equal(events.length,0);
  await tick(3000);
  engine.onFinal(turn('那库房怎么安排？'));await tick(350);
  requests[1].resolve(answer);await tick(0);
  assert.equal(events.length,1);
});

test('explicit source removal persists through 1801 turns',async t=>{
  const {engine,requests,tick}=fixture(t);
  const original={...turn('乙单报价三万。','price'),speaker:'me'};
  engine.onFinal(original);
  engine.removeSource('price');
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
  await tick(18010000);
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

test('a stale candidate is never shown after its version changed while waiting',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('还有空位吗？'));await tick(350);
  engine.onSelfSpeaking(true);
  requests[0].resolve(answer);await tick(0);
  assert.deepEqual(events,[]);
  engine.version++;
  engine.onSelfSpeaking(false);
  assert.deepEqual(events,[]);
});

test('self-answer cancels the pending question but a new question still waits 350 ms',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('几号发货？'));await tick(349);
  engine.onFinal({...turn('单子上写着，我看到了。'),speaker:'me'});await tick(351);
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
    engine.onFinal({...turn('我看到了。','resolved-'+state),speaker:'me'});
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

test('an acknowledgment is interpreted by the model even without a question mark',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('嗯。'));
  await tick(350);
  assert.equal(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,'嗯。');
  requests[0].resolve(silence);
  await tick(0);
  assert.deepEqual(events,[]);
});

test('a new final aborts stale generation and the model can decline the withdrawal',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('预计何时到货？'));
  await tick(350);
  engine.onFinal(turn('刚才那句作废。'));
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);
  await tick(350);
  assert.equal(requests.length,2);
  assert.equal(JSON.parse(requests[1].prompt.split('\n').at(-1)).q,'刚才那句作废。');
  requests[1].resolve(silence);
  await tick(0);
  assert.deepEqual(events,[]);
});

test('withdrawal followed by a new question sends both clauses intact',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('旧订单底价多少？'));
  engine.onFinal(turn('撤回刚才的问题，运费怎么算？'));
  await tick(349);assert.equal(requests.length,0);await tick(1);
  assert.equal(requests.length,1);
  const ctx=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.equal(ctx.q,'撤回刚才的问题，运费怎么算？');
  assert.match(JSON.stringify(ctx.history),/旧订单/);
  engine.stop();
});

test('a plausible self-answer can stay silent through the single model decision', async t => {
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('入场要带证件吗？哦，通知里写了，带工牌就够了。'));
  await tick(350);
  assert.equal(requests.length,1);
  requests[0].resolve(JSON.stringify({shouldRespond:false,evidence:'not_required',reply:'',sourceIds:[]}));
  await tick(350);
  assert.deepEqual(events,[]);
  assert.equal(requests.length,1);
});

test('a valid silent decision produces no display or retry',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('这是客户转述的报价'));
  await tick(350);
  requests[0].resolve(JSON.stringify({shouldRespond:false,evidence:'not_required',reply:'',sourceIds:[]}));
  await tick(350);
  assert.deepEqual(events,[]);
  assert.equal(requests.length,1);
  engine.stop();
});

test('dismissals, business cancellations and questions are passed through unchanged',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  const finals=['报告上写着，我们已经找到了。','撤回刚才的请求。','把刚才那批订单的退款取消了。',
    '你们找到了几处问题','撤回上一条改为确认新的截止日期。','请确认到货时间。上一个问题不必回应。'];
  for(const [i,text] of finals.entries()) {
    engine.onFinal(turn(text));
    await tick(350);
    assert.equal(requests.length,i+1);
    assert.equal(JSON.parse(requests.at(-1).prompt.split('\n').at(-1)).q,text);
    requests.at(-1).resolve(silence);
    await tick(0);
  }
  assert.deepEqual(events,[]);
});

for (const text of ['明天可以交货吗？上一题我看到了，不用了。','报价多少？运费我找到了，不用了。',
  '明天要交货吗？哦，通知里写了，交报名表就够了。','明天要交货吗？哦，通知里写了，提交报名表就够了。',
  '明天可以交货吗？通知里写了，入场带工牌就行了。','请报价、运费怎么付？通知里写了，转账就行了。',
  '请报价，运费怎么付？通知里写了，转账就行了。','明天可以交货吗？原来是上一题带工牌就行了。']) {
  test('preserve the complete question before a separate self-answer: '+text,async t=>{
    const {engine,requests,tick}=fixture(t);
    t.after(()=>engine.stop());
    engine.onFinal(turn(text));
    await tick(350);
    assert.equal(requests.length,1);
    assert.equal(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,text);
  });
}

test('permission checks that cross expiry cannot dispatch or confirm',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  let delay=0;
  engine.deps.now=()=>Date.now()+delay;
  engine.deps.valid=()=>{delay+=2651;return true;};
  engine.onFinal(turn('几点开门？'));
  await tick(350);
  assert.equal(requests.length,0);
  delay=0;
  engine.deps.valid=()=>true;
  engine.onFinal(turn('几点关门？'));
  await tick(350);
  requests[0].resolve(answer);
  await tick(0);
  const key=events[0].key;
  assert.ok(engine.read(key));
  engine.deps.valid=()=>{delay+=2651;return true;};
  assert.equal(engine.ack(key,()=>assert.fail('late write')),null);
});

test('record the same acknowledgement time that passed the deadline check',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('开场时间？'));
  await tick(350);
  requests[0].resolve(answer);await tick(0);
  const key=events[0].key;
  const {expiresAt}=engine.read(key);
  let now=expiresAt-1;
  engine.deps.now=()=>now++;
  assert.equal(engine.ack(key)?.shownAt,expiresAt-1);
});

test('an invalid vector retries once on another final and restores hybrid search',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const paths=[];
  let calls=0;
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,
    embed:async()=>Array(384).fill(++calls===1?0:1)};
  engine.deps.onRetrieval=x=>paths.push(x.actualPath);
  const add=i=>engine.onFinal({...turn('讨论事项'+i,'h'+i),time:i,speaker:'me'});
  add(1);await tick(0);
  assert.equal(calls,1);
  for(let i=2;i<=9;i++)add(i);
  await tick(0);
  engine.onFinal(turn('会议议题是什么？'));
  await tick(350);
  assert.equal(requests.length,1);
  assert.deepEqual(paths,['hybrid']);
  assert.equal(calls,11);
});

test('same-time revisions keep their original position inside and outside the recent six turns',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const record=i=>({...turn('先前说明'+i,'h'+i),time:500,speaker:'me'});
  for(let i=1;i<=8;i++)engine.onFinal(record(i));
  for(const i of [1,3])engine.onFinal({...record(i),revision:2,historical:true,text:'订正'+i});
  engine.onFinal(turn('门票多少钱？'));
  await tick(350);
  const data=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.deepEqual(Object.values(data.history).map(t=>t.text),
    ['订正1','先前说明2','订正3',...[4,5,6,7,8].map(i=>'先前说明'+i)]);
});

test('a tail merge after a history repair preserves the recent window and its earlier context',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const record=i=>({...turn('先前说明'+i,'h'+i),time:500,speaker:'me'});
  for(let i=1;i<=8;i++)engine.onFinal(record(i));
  const question=turn('门票多少钱？','q');
  engine.onFinal(question);
  engine.onFinal({...record(1),revision:2,historical:true,text:'订正1'});
  engine.onFinal({...question,revision:2,text:'门票多少钱？含餐吗？'});
  await tick(350);
  const data=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.deepEqual(Object.values(data.history).map(t=>t.text),['订正1',...[2,3,4,5,6,7,8].map(i=>'先前说明'+i)]);
});

test('a higher accepted revision restores a deleted turn without replaying the old version',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const source={...turn('交付周三。','x'),speaker:'me',revision:0};
  engine.onFinal(source);
  engine.removeSource('x',1);
  engine.onFinal({...source,revision:1,historical:true});
  assert.equal(engine.index.get('x'),undefined);
  engine.onFinal({...source,revision:2,text:'交付周五。',historical:true});
  engine.onFinal(turn('能否发货？'));
  await tick(350);
  assert.match(requests[0].prompt,/交付周五/);
  assert.doesNotMatch(requests[0].prompt,/交付周三/);
});

test('consecutive source removals refill the six most recent valid turns',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  for(let i=1;i<=8;i++)engine.onFinal({...turn('先前说明'+i,'h'+i),time:i,speaker:'me'});
  engine.removeSource('h7');engine.removeSource('h8');
  engine.onFinal(turn('门票多少钱？'));
  await tick(350);
  const data=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.deepEqual(Object.values(data.history).map(t=>t.text),[1,2,3,4,5,6].map(i=>'先前说明'+i));
});

test('a final from an unidentified speaker invalidates the held card and reaches the model',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal({...turn('库存三箱。'),speaker:'me'});
  engine.onFinal({...turn('现场能放几箱？'),speaker:'unknown'});
  await tick(350);
  engine.onSelfSpeaking(true);
  requests[0].resolve(answer);
  await tick(0);
  engine.onFinal({...turn('刚才那句作废。'),speaker:'unknown'});
  engine.onSelfSpeaking(false);
  await tick(350);
  const sent=JSON.parse(requests[1].prompt.split('\n').at(-1));
  assert.equal(sent.q,'刚才那句作废。');
  assert.equal(sent.history.s1.text,'库存三箱。');
  requests[1].resolve(silence);
  await tick(0);
  assert.deepEqual(events,[]);
});

test('unauthorized and non-transmitted source identifiers never surface',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  for(const id of ['s99','q','m3']){
    engine.onFinal(turn('什么时间交货？',id));await tick(350);
    requests.at(-1).resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:'周五。',sourceIds:[id]}));
    await tick(0);
  }
  assert.deepEqual(events,[]);
  engine.stop();
});

test('a repeated withdrawal cannot delete another turn or let an old result through',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('报价三万。'));
  engine.onFinal(turn('折扣多少？'));
  await tick(350);
  const withdrawal=turn('撤回上一条。');
  engine.onFinal(withdrawal);
  engine.onFinal(withdrawal);
  requests[0].resolve(answer);await tick(0);
  engine.onFinal(turn('报价是多少？'));
  await tick(350);
  assert.match(requests[1].prompt,/报价三万/);
  assert.match(requests[1].prompt,/折扣多少.*撤回上一条/);
  engine.onFinal(turn('撤回刚才的问题，嗯。'));
  assert.ok(requests[1].opts.abortSignal.aborted);
  requests[1].resolve(answer);await tick(350);
  assert.equal(requests.length,3);
  requests[2].resolve(silence);await tick(0);
  assert.deepEqual(events,[]);
  engine.stop();
});

test('mode switch preserves same-meeting turns and aborts old work',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal({...turn('乙单报价三万。'),speaker:'me'});
  engine.onFinal(turn('旧问题？'));await tick(350);
  assert.equal(engine.changeMode('another',{modeId:'wrong'}),false);
  assert.ok(engine.changeMode('one',{modeId:'custom',materials:async()=>[],allowed:()=>true}));
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);await tick(0);
  engine.onFinal(turn('小李，请报库存。'));await tick(350);
  assert.equal(requests.length,2);
  requests[1].resolve(silence);await tick(0);
  for(let i=0;i<8;i++)engine.onFinal({...turn('无关包装'+i),speaker:'me'});
  engine.onFinal(turn('乙单报价多少？'));await tick(350);
  assert.match(requests[2].prompt,/乙单报价三万/);
  assert.match(requests[2].prompt,/custom/);
  assert.deepEqual(events,[]);
  engine.stop();
});

test('the model receives the complete discussion around a withdrawal',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  engine.onFinal(turn('乙单报价三万。'));
  engine.onFinal(turn('嗯。'));
  engine.onFinal(turn('撤回刚才的报价。'));
  await tick(350);
  const sent=JSON.parse(requests[0].prompt.split('\n').at(-1));
  assert.equal(sent.q,'撤回刚才的报价。');
  assert.deepEqual(Object.values(sent.history).map(turn=>turn.text),['乙单报价三万。','嗯。']);
});

test('the question focus is separate from the original turn stored on acknowledgement',async t=>{
  const {engine,requests,tick,events}=fixture(t);
  const original=turn('上一题不用回答了，运费是多少？');
  engine.onFinal(original);await tick(350);
  assert.equal(JSON.parse(requests[0].prompt.split('\n').at(-1)).q,original.text);
  requests[0].resolve(answer);await tick(0);
  assert.deepEqual(engine.ack(events[0].key).question,original);
  engine.stop();
});

test('a merge before dispatch sends only the combined question and deduplicates the raw finals',async t=>{
  const {engine,requests,tick,events}=fixture(t);
  t.after(()=>engine.stop());
  const old=turn('运费多少？','a');
  engine.onFinal(old);await tick(100);
  const merged={...old,text:'运费多少？含税吗？',rawSegmentIds:['a','b'],finalizedAt:Date.now()};
  engine.onFinal(merged);
  await tick(350);
  assert.equal(requests.length,1);
  assert.equal(engine.isDuplicate('b',0),true);
  engine.onFinal(merged);
  requests[0].resolve(answer);await tick(0);
  assert.deepEqual(engine.ack(events[0].key).question,merged);
});

test('a merge after dispatch invalidates the reply without spending a second request',async t=>{
  const {engine,requests,tick,events}=fixture(t);
  t.after(()=>engine.stop());
  const old=turn('运费多少？','a');
  engine.onFinal(old);await tick(350);
  const merged={...old,text:'运费多少？含税吗？',rawSegmentIds:['a','b']};
  engine.onFinal(merged);
  assert.ok(requests[0].opts.abortSignal.aborted);
  requests[0].resolve(answer);await tick(350);
  assert.equal(requests.length,1);
  assert.equal(engine.isDuplicate('b',0),true);
  assert.equal(engine.index.get('a').text,merged.text);
  assert.deepEqual(events,[]);
});

test('a named approval withdrawal invalidates the matching decision before or during generation',async t=>{
  const {engine,requests,tick,events}=fixture(t);
  const say=(id,text)=>engine.onFinal({...turn(text,id),speaker:'me'});
  say('a','我方已批准周三开机。');
  say('a2','我方已同意周三开机。');
  say('b','我方已同意周四接送。');
  say('c','撤回刚才的周三开机批准。');
  assert.ok(engine.index.get('a'));
  assert.ok(engine.index.get('a2'));
  assert.ok(engine.index.get('b'));
  engine.onFinal(turn('周四能接送吗？'));
  await tick(349);
  assert.equal(requests.length,0);
  await tick(1);
  assert.equal(requests.length,1);
  assert.match(requests[0].prompt,/周三开机.*撤回刚才的周三开机/);
  say('d','我方收回之前的周四接送的授权。');
  assert.equal(requests[0].opts.abortSignal.aborted,true);
  requests[0].resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:'我方已同意周四接送。',sourceIds:['s1']}));
  await tick(350);
  assert.deepEqual(events,[]);
  assert.ok(engine.index.get('b'));
  engine.stop();
});

test('withdraw the named fact across intervening turns without deleting the intervening statement',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('备件保修期是十八个月。'));
  engine.onFinal(turn('请看下一页。'));
  engine.onFinal(turn('嗯。'));
  engine.onFinal(turn('撤回刚才的保修期。'));
  engine.onFinal(turn('备件保修期定了吗？'));await tick(350);
  assert.match(requests[0].prompt,/十八个月.*撤回/);
  assert.match(requests[0].prompt,/请看下一页/);
  engine.stop();
});

test('withdrawal retains both subjects rather than rewriting history',async t=>{
  const {engine,requests,tick}=fixture(t);
  for(const [original,withdrawal] of [
    ['西厅的清洁费为八百元。','撤回刚才的报价。'],
    ['栈桥的通行时段是上午。','刚才的开放时间我收回。'],
    ['蓝鲸馆的租金四千元。','撤回刚才的蓝鲸馆租金。'],
    ['装卸平台的限重是两吨。','前面那个重量限制我撤回。']
  ]){
    engine.onFinal(turn(original));
    const other=original.includes('租金')?'红杉馆的租金五千元。':'请看平面图。';
    engine.onFinal(turn(other));
    engine.onFinal(turn(withdrawal));
    assert.ok(engine.index.get(original));
    assert.ok(engine.index.get(other));
  }
  for(const text of ['别管刚才那道题了。','上一条提问撤销。','前一条提问作废。',
    '前一个问题作废。','刚才那道题不算。','把上一条提问撤回。']){
    engine.onFinal(turn('新问题？',text+'q'));
    engine.onFinal(turn(text));
    assert.ok(engine.index.get(text+'q'));
    await tick(350);
    assert.equal(JSON.parse(requests.at(-1).prompt.split('\n').at(-1)).q,text);
    requests.at(-1).resolve(silence);
    await tick(0);
  }
  engine.stop();
});

test('keep the original and the later withdrawal together',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('北区的储存上限为六十箱。'));
  engine.onFinal(turn('北区的储存上限是多少？'));
  engine.onFinal(turn('撤回刚才的北区容量。'));
  engine.onFinal(turn('北区容量是多少？'));
  await tick(350);
  assert.match(requests[0].prompt,/六十箱.*撤回/);
  engine.stop();
});

test('withdrawing a fee schedule invalidates the price across intervening unrelated turns',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal(turn('西馆年费四万元。'));
  engine.onFinal(turn('请打开平面图。'));
  engine.onFinal(turn('撤回刚才的收费标准。'));
  engine.onFinal(turn('西馆年费怎么收？'));await tick(350);
  assert.match(requests[0].prompt,/四万元.*撤回/);
  assert.match(requests[0].prompt,/平面图/);
  engine.stop();
});

test('one symmetric encoding per revision, absolute deadline, no post-question leakage',async t=>{
  const {engine,requests,tick}=fixture(t);
  const calls=[], paths=[], vector=Array(384).fill(1);
  engine.deps.onRetrieval=x=>paths.push(x.actualPath);
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,
    embed(text){ calls.push(text);return text.includes('下一页')?new Promise(()=>{}):Promise.resolve(vector); },
    embedQuery:async text=>{calls.push(text);return vector}};
  // Hybrid ranking needs at least one candidate outside the six recent turns.
  for(let i=0;i<7;i++) {
    engine.onFinal({...turn('历史费率'+i),time:100+i,historical:true});
    await tick(0);
  }
  const q=turn('本页的费率是多少？');
  engine.onFinal({...q,finalizedAt:Date.now()-25});
  await tick(200);
  engine.onFinal({...turn('请看下一页。'),historical:true});
  await tick(124);assert.equal(requests.length,0);
  await tick(1);assert.equal(requests.length,1);
  assert.doesNotMatch(requests[0].prompt,/请看下一页/);
  assert.deepEqual(paths,['hybrid']);
  assert.equal(calls.filter(x=>x===q.text).length,1);
  engine.stop();
});

test('pending historical encoding cannot block mixed retrieval from ready history',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const pending=Promise.withResolvers();
  const vector=Array(384).fill(1), queries=[], paths=[];
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,
    embed:async text=>text==='older vector pending' ? pending.promise : vector,
    embedQuery:async text=>{queries.push(text);return vector;}};
  engine.deps.onRetrieval=row=>paths.push(row.actualPath);
  engine.onFinal({...turn('service expiration','ready'),time:100,historical:true});
  await tick(0);
  engine.onFinal({...turn('older vector pending','pending'),time:101,historical:true});
  engine.onFinal({...turn('maintenance deadline','exact'),time:102,historical:true});
  for(let i=0;i<6;i++) engine.onFinal({...turn('recent '+i),time:200+i,historical:true});
  engine.onFinal(turn('maintenance deadline?','q'));
  await tick(350);
  assert.equal(requests.length,1);
  assert.deepEqual(queries,['maintenance deadline?']);
  assert.deepEqual(paths,['hybrid']);
  const history=Object.values(JSON.parse(requests[0].prompt.split('\n').at(-1)).history).map(row=>row.text);
  assert.ok(history.includes('service expiration'));
  assert.ok(history.includes('maintenance deadline'));
  assert.ok(engine.index.vector(engine.index.get('q')));
  pending.resolve(vector);
  requests[0].resolve(silence);
  await tick(0);
  assert.equal(requests.length,1);
});

test('the lexical leader stays in the serialized hybrid prompt under budget pressure',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const queryVector=Array.from({length:384},(_,i)=>Number(i===0));
  const weakVector=Array.from({length:384},(_,i)=>i===0?0.5:i===1?1:0);
  const correction='atlas venue red hall cancellation confirmed';
  const longMatch='atlas venue '+'物流排期与现场准备。'.repeat(440);
  const record=(id,text,time)=>engine.onFinal({...turn(text,id),time,historical:true});
  record('correction',correction,1);
  record('large',longMatch,2);
  assert.ok(engine.index.acceptVector('large',1,'',queryVector));
  for(let i=0;i<5;i++) {
    record('d'+i,'atlas venue logistics schedule old proposal memo '+i,3+i);
    assert.ok(engine.index.acceptVector('d'+i,1,'',weakVector));
  }
  for(let i=0;i<6;i++) record('r'+i,'近期工作进度记录。'.repeat(100)+i,20+i);
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,embed:async()=>queryVector};
  const paths=[];
  engine.deps.onRetrieval=sample=>paths.push(sample.actualPath);
  engine.onFinal(turn('atlas venue cancellation','q'));
  await tick(350);
  assert.equal(requests.length,1);
  assert.deepEqual(paths,['hybrid']);
  const {estimateQCloudInputTokens}=loadReplyModule('electron/llm/QCloudRequestPolicy.ts');
  const {prompt}=requests[0];
  assert.ok(estimateQCloudInputTokens(prompt)<=8000);
  const payload=JSON.parse(prompt.split('\n').at(-1));
  const texts=Object.values(payload.history).map(row=>row.text);
  assert.equal(payload.q,'atlas venue cancellation');
  assert.equal(texts[0],correction);
  assert.ok(!texts.includes(longMatch));
  assert.match(texts.at(-1),/5$/);
});

test('a timed-out vector stays the only queued query until the worker responds',async t=>{
  const {engine,requests,tick}=fixture(t);
  t.after(()=>engine.stop());
  const historyJob=Promise.withResolvers();
  const queryJob=Promise.withResolvers();
  const vec=Array.from({length:384},(_,i)=>Number(i===0));
  const paths=[];
  let queries=0;
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,
    embed:async text=>text==='blocked' ? historyJob.promise : vec,
    embedQuery:async()=>{queries++;return queryJob.promise;}};
  engine.deps.onRetrieval=sample=>paths.push(sample.actualPath);
  engine.onFinal({...turn('historic venue','older'),time:100,historical:true});
  await tick(0);
  engine.onFinal({...turn('blocked','blocked'),time:101,historical:true});
  for(let i=0;i<6;i++) engine.onFinal({...turn('recent '+i),time:200+i,historical:true});
  for(let i=0;i<30;i++) {
    engine.onFinal(turn('venue question '+i,'q'+i));
    await tick(350);await tick(16);
    assert.equal(requests.length,i+1);
    requests.at(-1).resolve(silence);await tick(0);
  }
  assert.equal(queries,1);
  assert.deepEqual(paths,Array(30).fill('bm25'));
  queryJob.resolve(vec);await tick(0);
  engine.onFinal(turn('venue question after query resumes','resumed'));
  await tick(350);
  assert.equal(queries,2);
  assert.equal(paths.at(-1),'hybrid');
  historyJob.resolve(vec);
});

test('a pending shared vector never extends the 370ms cutoff and can still populate the index',async t=>{
  const {engine,requests,tick}=fixture(t);
  const work=Promise.withResolvers();let calls=0;
  engine.deps.local={name:'local',space:'',symmetric:true,isReady:()=>true,
    embed:()=>{calls++;return work.promise},embedQuery:()=>{calls++;return work.promise}};
  engine.onFinal(turn('问一个问题？','q'));
  await tick(350);await tick(20);
  assert.equal(requests.length,1);assert.equal(calls,1);
  work.resolve(Array(384).fill(1));await tick(10);
  assert.equal(engine.index.hasVector(new Set()),true);
  assert.equal(requests.length,1);engine.stop();
});

test('historical identity edits never occupy the latest six, late relevant correction cancels before transport',async t=>{
  const {engine,requests,tick}=fixture(t);
  engine.onFinal({...turn('天气晴朗','old'),speaker:'me',time:1});
  for(let i=0;i<6;i++) engine.onFinal({...turn('编号'+i),speaker:'me',time:200+i});
  engine.onFinal(turn('运费多少？','q'));
  await tick(100);
  engine.onFinal({...turn('天气晴朗','old'),time:1,finalizedAt:Date.now(),speaker:'other',revision:2});
  await tick(250);assert.equal(requests.length,1);
  const history=Object.values(JSON.parse(requests[0].prompt.split('\n').at(-1)).history);
  assert.equal(history[0].speaker,'other');
  assert.deepEqual(history.slice(-6).map(t=>t.text),Array.from({length:6},(_,i)=>'编号'+i));
  engine.onFinal({...turn('先前的批准撤销了。'),time:900,finalizedAt:Date.now()});
  assert.ok(requests[0].opts.abortSignal.aborted);
  engine.stop();
});

test('fractional timer wakeups cannot send before 350 ms of monotonic time',async t=>{
  const {engine,requests,tick}=fixture(t);
  let mono=1000;
  engine.deps.now=()=>mono;
  engine.onFinal(turn('两个仓库有多大？'));
  mono=1349.64;
  await tick(350);
  assert.equal(requests.length,0);
  mono=1350.64;
  await tick(1);
  assert.equal(requests.length,1);
  engine.stop();
});

test('an unconfirmed partial does not revoke a visible suggestion or cancel a later final',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  engine.onFinal(turn('几个仓库？'));
  await tick(350);requests[0].resolve(answer);await tick(0);
  engine.onSelfSpeaking(true);
  assert.equal(events.length,1);
  await tick(2200);
  engine.onFinal(turn('最晚能到几点？'));
  await tick(350);requests[1].resolve(answer);await tick(0);
  await tick(450);
  assert.ok(engine.read(events.at(-1).key));
  engine.stop();
});

test('a mode revocation retracts an acknowledged reply without a new transcript and unsubscribes',async t=>{
  const {engine,requests,events,tick}=fixture(t);
  let notify,removed=0;
  engine.changeMode('one',{watch:fn=>{notify=fn;return ()=>{removed++}}});
  engine.onFinal(turn('几个仓库？'));
  await tick(350);requests[0].resolve(answer);await tick(0);
  const key=events[0].key;
  assert.ok(engine.ack(key));
  notify();
  assert.deepEqual(events[1],{type:'retract',key});
  engine.stop();
  assert.equal(removed,1);
});
