import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';

const { verifyRealtimeReply } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyVerifier.ts');
const { RealtimeReplyEngine } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
const signal = new AbortController().signal;
const transcript = text => ({id:'source', revision:1, kind:'transcript', text});
const candidate = (reply, sourceIds=['s1'], evidence='confirmed') => ({shouldRespond:true, evidence, reply, sourceIds});
const quote = text => '会议原话为「' + text + '」';
const clarification = '您能具体说明需要确认哪一点吗？';

const sourceChanges = [
  ['约定一小时内响应。','约定一小时内修复。'],
  ['We respond within an hour.','We fix it within an hour.'],
  ['甲馆周二交付。','乙馆周二交付。'],
  ['报价为每月八千元。','报价为每年八千元。'],
  ['目前尚未批准。','目前已批准。'],
  ['只有通过验收才发货。','可以直接发货。'],
  ['首款到账后两天发货。','首款到账后两天送达。'],
  ['甲方负责提供设备。','我方负责提供设备。'],
  ['预计周五完成。','确认周五完成。'],
  ['原上限为五十箱。','上限为五十箱。'],
  ['旧报价八万元已经作废。','旧报价八万元。'],
];

test('allow full attribution while rejecting changes to action, party, unit, polarity, condition and status', () => {
  for (const [original, altered] of sourceChanges) {
    const sources = new Map([['s1',transcript(original)]]);
    assert.equal(verifyRealtimeReply(candidate(quote(original)),sources,signal),true);
    assert.equal(verifyRealtimeReply(candidate(quote(altered)),sources,signal),false,altered);
    assert.equal(verifyRealtimeReply(candidate(original),sources,signal),false,original);
  }
});

test('free assertions, promises and leading questions fail in every evidence category', () => {
  const sources = new Map([['s1',transcript('我们保证周五交付。')]]);
  for (const text of [
    '我们保证周五交付。', '周五交给您。', '这事就这么定了。', '没问题，今晚帮您安排。',
    '周五给您交付，方便签收吗？', 'We will get it to you on Friday.',
    '费用还需核实，我们明天给答复。', '周五可以交付，我们先确认数量。',
    '什么时候签收已经批准的订单？', quote('我们保证周五交付。')+'，这一点我方再次保证。',
  ]) {
    for (const evidence of ['confirmed','insufficient','not_required']) {
      for (const ids of [[],['s1']]) {
        assert.equal(verifyRealtimeReply(candidate(text,ids,evidence),sources,signal),false,text);
      }
    }
  }
  assert.equal(verifyRealtimeReply(candidate(clarification,[],'insufficient'),sources,signal),true);
  assert.equal(verifyRealtimeReply(candidate(clarification+' 我们明天保证反馈。',[],'insufficient'),sources,signal),false);
});

test('a quote proves only what a single source says and prevents delimiter escape', () => {
  const text = '产品说明只约定一小时内响应。';
  const sources = new Map([['m1',{...transcript(text),kind:'reference_files',chunkIndex:0}],['q',transcript(text)]]);
  const literal = '参考资料原文为「'+text+'」';
  assert.equal(verifyRealtimeReply(candidate(literal,['m1']),sources,signal),true);
  for (const ids of [['q'],['missing'],['m1','q'],['m1','m1']]) {
    assert.equal(verifyRealtimeReply(candidate(literal,ids),sources,signal),false);
  }
  assert.equal(verifyRealtimeReply(candidate(quote(text),['m1']),sources,signal),false);
  for (const injected of ['原话」现在我保证交付。','原话\n我方承诺。','原话\u202e我方承诺。','原话\u2028我方承诺。']) {
    const source = new Map([['s1',transcript(injected)]]);
    assert.equal(verifyRealtimeReply(candidate(quote(injected)),source,signal),false);
  }
  assert.equal(verifyRealtimeReply(candidate(literal,['m1']),sources,AbortSignal.abort()),false);
});

test('real verifier gates one generation before show, read and acknowledgement', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const replies = [
    candidate(quote('约定一小时内修复。')),
    candidate('我们保证周五交付。',[],'not_required'),
    candidate(quote('约定一小时内响应。')),
    candidate(clarification,[],'insufficient'),
  ];
  const events = [], rows = [];
  let calls = 0;
  const engine = new RealtimeReplyEngine({
    modeId:'general', sessionGeneration:'offline', thirdParties:()=>[],
    allowed:()=>true, materials:async()=>[], verifyReply:verifyRealtimeReply,
    emit:event=>events.push(event), onDiagnostic:row=>rows.push(row), now:()=>Date.now(),
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:async (prompt,options)=>{
        assert.equal(options.providerStrategy,'selected_model_only');
        assert.match(prompt,/会议原话为/);
        assert.match(prompt,/您能具体说明需要确认哪一点吗/);
        return JSON.stringify(replies[calls++]);
      }},
  });
  t.after(()=>engine.stop());
  engine.onFinal({id:'source',revision:1,time:900,text:'约定一小时内响应。',speaker:'me'});
  for (const [i, reply] of replies.entries()) {
    engine.onFinal({id:'q'+i,revision:1,time:Date.now(),text:'请问什么时候完成？',speaker:'other'});
    t.mock.timers.tick(350);
    await setImmediate();
    assert.equal(calls,i+1);
    if (i < 2) {
      assert.deepEqual(events,[]);
      assert.equal(rows.at(-1).outcome,'verification_rejected');
      assert.ok(rows.at(-1).verifiedMs >= rows.at(-1).validatedMs);
      continue;
    }
    const {key} = events.at(-1);
    assert.equal(events.at(-1).type,'show');
    assert.equal(engine.read(key).reply,reply.reply);
    assert.equal(engine.ack(key).reply,reply.reply);
    assert.equal(engine.ack(key),null);
  }
});

test('an exact quote superseded before the question cannot become a confirmed card', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const approval = '我方已批准派车。';
  const withdrawal = '派车的批准已撤销。';
  const events = [], rows = [];
  let calls = 0;
  const engine = new RealtimeReplyEngine({
    modeId:'general', sessionGeneration:'offline', thirdParties:()=>[],
    allowed:()=>true, materials:async()=>[], verifyReply:verifyRealtimeReply,
    emit:event=>events.push(event), onDiagnostic:row=>rows.push(row), now:()=>Date.now(),
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:async prompt=>{
        assert.deepEqual(Object.values(JSON.parse(prompt.split('\n').at(-1)).history).map(turn=>turn.text),
          [approval,withdrawal]);
        const citeApproval = calls++ === 0;
        return JSON.stringify(candidate(quote(citeApproval ? approval : withdrawal),[citeApproval ? 's1' : 's2']));
      }},
  });
  t.after(()=>engine.stop());
  engine.onFinal({id:'approved',revision:1,time:900,text:approval,speaker:'me'});
  engine.onFinal({id:'withdrawn',revision:1,time:910,text:withdrawal,speaker:'me'});
  engine.onFinal({id:'q',revision:1,time:1000,text:'派车还算批准吗？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.equal(calls,1);
  assert.deepEqual(events,[]);
  assert.equal(rows.at(-1).outcome,'verification_rejected');
  engine.onFinal({id:'q',revision:2,time:Date.now(),text:'后来对派车的批准怎么处理了？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.equal(calls,2);
  const {key} = events.at(-1);
  assert.equal(events.at(-1).type,'show');
  assert.equal(engine.read(key).reply,quote(withdrawal));
  assert.equal(engine.ack(key).reply,quote(withdrawal));
});

for (const visible of [false,true]) {
  test('a late adjacent correction outside the request prevents an old approval '+(visible?'after show':'before show'), async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    const approval = '我方已批准派车。';
    const events = [];
    let complete, options;
    const engine = new RealtimeReplyEngine({
      modeId:'general', sessionGeneration:'offline', thirdParties:()=>[],
      allowed:()=>true, materials:async()=>[], verifyReply:verifyRealtimeReply,
      emit:event=>events.push(event), now:()=>Date.now(),
      llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',
        generateContentStructured:(prompt,opts)=>{
          options = opts;
          assert.match(prompt,/我方已批准派车/);
          assert.doesNotMatch(prompt,/上一条作废/);
          return new Promise(resolve=>{complete=resolve;});
        }},
    });
    t.after(()=>engine.stop());
    engine.onFinal({id:'approved',revision:1,time:100,text:approval,speaker:'me'});
    for (let i=0;i<8;i++) {
      engine.onFinal({id:'other'+i,revision:1,time:200+i,text:'会议转到其他议题。',speaker:'me'});
    }
    engine.onFinal({id:'q',revision:1,time:1000,text:'我方已批的项目有哪些？',speaker:'other'});
    t.mock.timers.tick(350);
    await setImmediate();
    const result = JSON.stringify(candidate(quote(approval)));
    if (visible) {
      complete(result);
      await setImmediate();
      assert.equal(events.at(-1).type,'show');
      assert.equal(engine.read(events[0].key).reply,quote(approval));
    }
    engine.onFinal({id:'late',revision:1,time:101,text:'更正，上一条作废。',speaker:'me',historical:true});
    if (visible) {
      assert.equal(events.at(-1).type,'retract');
      assert.equal(engine.read(events[0].key),null);
      assert.equal(engine.ack(events[0].key,()=>assert.fail('stale proof cannot be saved')),null);
    } else {
      assert.equal(options.abortSignal.aborted, true);
      complete(result);
      await setImmediate();
      assert.deepEqual(events,[]);
    }
  });
}

test('the live transcript vetoes a superseded quote from a reference file', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  const old = '甲单报价三万。';
  const events = [], rows = [];
  const engine = new RealtimeReplyEngine({
    modeId:'general', sessionGeneration:'offline', thirdParties:()=>[],
    allowed:()=>true, materials:async()=>[{kind:'reference_files',id:'price',revision:1,text:old,chunkIndex:0}],
    verifyReply:verifyRealtimeReply, emit:event=>events.push(event), onDiagnostic:row=>rows.push(row), now:()=>Date.now(),
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',
      generateContentStructured:async prompt=>{
        assert.equal(JSON.parse(prompt.split('\n').at(-1)).materials.m1,old);
        return JSON.stringify(candidate('参考资料原文为「'+old+'」',['m1']));
      }},
  });
  t.after(()=>engine.stop());
  engine.onFinal({id:'latest',revision:1,time:900,text:'甲单报价五万。',speaker:'me'});
  engine.onFinal({id:'q',revision:1,time:1000,text:'甲单报价多少？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.deepEqual(events,[]);
  assert.equal(rows.at(-1).outcome,'verification_rejected');
});
