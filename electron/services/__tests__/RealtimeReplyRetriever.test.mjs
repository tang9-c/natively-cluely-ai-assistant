import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const { RealtimeReplyRetriever, rrfScore } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyRetriever.ts');
const vec = Array(384).fill(1);
const turn = (id,text,revision=1) => ({id,text,time:revision,revision,speaker:'other'});
test('long meetings, edits, deletion, late vectors and isolation', () => {
  const index = new RealtimeReplyRetriever('local');
  index.upsert(turn('a','乙单报价三万'));
  index.upsert(turn('b','乙单报价更正为两万'));
  for (let i=2;i<1801;i++) index.upsert(turn(String(i),'项目排班'));
  index.upsert(turn('a','乙单旧报价作废',2));
  assert.equal(index.acceptVector('a',1,'local',vec),false);
  assert.equal(index.acceptVector('a',2,'wrong',vec),false);
  assert.equal(index.acceptVector('a',2,'local',[1]),false);
  assert.equal(index.search('乙单报价',new Set(),vec).path,'bm25');
  assert.ok(index.search('乙单报价',new Set()).turns.some(t=>t.id==='b'));
  index.remove('a');
  assert.deepEqual(index.search('乙单报价',new Set()).turns.map(t=>t.id),['b']);
  index.clear();
  assert.equal(index.acceptVector('b',1,'local',vec),false);
  assert.deepEqual(index.search('乙单报价',new Set()).turns,[]);
});
test('hybrid excludes recent turns and revised vectors',()=>{
  assert.equal(rrfScore([1,2]),1/61+1/62);
  const index = new RealtimeReplyRetriever('local');
  index.upsert(turn('x','合同日期'));
  assert.ok(index.acceptVector('x',1,'local',vec));
  assert.equal(index.search('日期',new Set(),vec).path,'hybrid');
  assert.deepEqual(index.search('合同',new Set(['x']),vec).turns,[]);
  index.upsert(turn('x','日期取消',2));
  assert.equal(index.search('日期',new Set(),vec).path,'bm25');
});

test('retain intervening corrections even when only the old value ranks',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('a','周一交货。'));
  index.upsert(turn('b','换个包装。'));
  index.upsert(turn('c','更正，周五交货。'));
  assert.ok(index.search('周一',new Set()).turns.some(t=>t.id==='c'));
});

test('query by old amount also retrieves latest amount on the same order',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('old','甲单报价三万。'));
  index.upsert(turn('other','乙单报价两万。'));
  index.upsert(turn('new','甲单报价五万。'));
  assert.deepEqual(index.search('三万',new Set()).turns.map(t=>t.id),['old','new']);
});

test('parse each indexed version once, including corrections, with no re-parsing on search',()=>{
  const policy=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  let parsed=0;
  const {RealtimeReplyRetriever: Index}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyRetriever.ts',{
    './RealtimeReplyPolicy':{...policy,indexFact:text=>{parsed++;return policy.indexFact(text)}},
  });
  const index=new Index('local');
  index.upsert(turn('a','我方已批准派车。'));
  index.upsert(turn('b','派车的批准已撤销。'));
  index.upsert(turn('b','派车的批准已撤销。'));
  assert.equal(parsed,2);
  for(let i=0;i<3;i++) assert.deepEqual(index.search('批准派车',new Set()).turns.map(t=>t.id),['a','b']);
  index.upsert(turn('b','另开会议。',2));
  assert.deepEqual(index.search('批准派车',new Set()).turns.map(t=>t.id),['a']);
  assert.equal(parsed,3);
});

test('a query vector alone cannot provide hybrid retrieval evidence',()=>{
  const r=new RealtimeReplyRetriever('local');
  r.upsert(turn('q','报价多少？'));
  assert.equal(r.search('报价多少？',new Set(['q']),vec).path,'bm25');
});
