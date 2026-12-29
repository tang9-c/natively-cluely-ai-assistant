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

test('lexical ranking only selects matching history and keeps the indexed originals unchanged',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('old','甲单报价三万。',1));
  index.upsert(turn('other','乙单报价两万。',2));
  index.upsert(turn('new','甲单报价五万。',3));
  assert.deepEqual(index.search('三万',new Set()).turns.map(t=>t.id),['old']);
  assert.deepEqual(index.recentBefore(undefined,2).map(t=>t.id),['other','new']);
  assert.equal(index.get('old').text,'甲单报价三万。');
});

test('partial vectors add semantic candidates without hiding lexical-only history',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('exact','maintenance deadline'));
  index.upsert(turn('related','service expiration'));
  index.upsert(turn('stale','service end'));
  assert.ok(index.acceptVector('related',1,'local',vec));
  assert.ok(index.acceptVector('stale',1,'local',vec));
  index.upsert(turn('stale','service start',2));
  const result=index.search('maintenance deadline',new Set(),vec);
  assert.equal(result.path,'hybrid');
  assert.deepEqual(result.turns.map(turn=>turn.id),['exact','related']);
  assert.equal(index.search('maintenance deadline',new Set(['related']),vec).path,'bm25');
});

test('partial fusion reserves a slot for the lexical leader when all six other turns have vectors',()=>{
  const index=new RealtimeReplyRetriever('local');
  const queryVector=Array.from({length:384},(_,i)=>Number(i===0));
  const weakVector=Array.from({length:384},(_,i)=>i===0?0.5:i===1?1:0);
  const correction={...turn('correction','atlas venue red hall cancellation confirmed'),time:1};
  index.upsert(correction);
  for(let i=0;i<6;i++) {
    index.upsert({...turn('d'+i,'atlas venue logistics schedule old proposal memo '+i),time:2+i});
    assert.equal(index.acceptVector('d'+i,1,'local',weakVector),true);
  }
  const query='atlas venue cancellation';
  assert.ok(index.search(query,new Set()).turns.includes(correction));
  const partial=index.search(query,new Set(),queryVector);
  assert.equal(partial.path,'hybrid');
  assert.equal(partial.turns.length,6);
  assert.ok(partial.turns.includes(correction));
  assert.equal(index.acceptVector(correction.id,1,'local',queryVector),true);
  assert.ok(index.search(query,new Set(),queryVector).turns.includes(correction));
});

test('a query vector alone cannot provide hybrid retrieval evidence',()=>{
  const r=new RealtimeReplyRetriever('local');
  r.upsert(turn('q','报价多少？'));
  assert.equal(r.search('报价多少？',new Set(['q']),vec).path,'bm25');
});

test('vectors without a positive match keep the BM25 path and ordering',()=>{
  const index=new RealtimeReplyRetriever('local');
  const query=Array(384).fill(0), opposite=Array(384).fill(0), orthogonal=Array(384).fill(0);
  query[0]=1;
  opposite[0]=-1;
  orthogonal[1]=1;
  index.upsert(turn('exact','maintenance deadline'));
  index.upsert(turn('other','service expiration'));
  assert.ok(index.acceptVector('exact',1,'local',orthogonal));
  assert.ok(index.acceptVector('other',1,'local',opposite));
  const fallback=index.search('maintenance deadline',new Set(),query);
  assert.deepEqual(fallback,index.search('maintenance deadline',new Set()));
});

test('fusion uses exactly 30 positive matches per channel, stable across ties and exclusions',()=>{
  const index=new RealtimeReplyRetriever('local');
  const query=Array(384).fill(0), orthogonal=Array(384).fill(0);
  query[383]=1;
  orthogonal[0]=1;
  function add(id,text,vector,time=1) {
    index.upsert({...turn(id,text),time});
    assert.ok(index.acceptVector(id,1,'local',vector));
  }
  for(let i=0;i<29;i++) add('l'+i,'delivery',orthogonal);
  for(let i=0;i<29;i++) add('v'+i,'other',query);
  // Only the first shared match earns both ranks at the cutoff.
  add('a','delivery',query);
  add('b','delivery',query);
  const ids=(...excluded)=>index.search('delivery',new Set(excluded),query).turns.map(t=>t.id);
  assert.deepEqual(ids(),['l0','l1','l2','v0','v1','a']);
  assert.deepEqual(ids('a'),['l0','l1','l2','v0','v1','b']);
  add('late','delivery',orthogonal,2);
  assert.deepEqual(ids(),['l0','l1','v0','v1','v2','late']);
  assert.deepEqual(ids('l0'),['l1','l2','v0','v1','a','late']);
});

test('hybrid scores distinguish close matches and exclude nonpositive vectors',()=>{
  const index=new RealtimeReplyRetriever('local');
  const query=Array(384).fill(0);
  query[0]=1;
  for(const [i,x] of [-1,0,1,2,3,4,5,6,1.00000001].entries()){
    const vector=[...query];
    vector[0]=x;
    vector[383]=1;
    index.upsert(turn(String(i),'other'));
    assert.ok(index.acceptVector(String(i),1,'local',vector));
  }
  const result=(skip)=>index.search('delivery',new Set(skip),query).turns.map(t=>t.id);
  assert.deepEqual(result([]),['3','4','5','6','7','8']);
  assert.deepEqual(result(['3','4','5','6','7']),['2','8']);
});

test('history ranking stays bounded when unrelated or unmatched corrections are indexed',()=>{
  const index=new RealtimeReplyRetriever('local');
  for(let i=0;i<31;i++) index.upsert(turn(String(i),'我方已批准派车。'));
  index.upsert(turn('revoked','改了，刚才那条不算。',2));
  assert.deepEqual(index.search('批准派车',new Set()).turns.map(t=>t.id),['0','1','2','3','4','5']);
  assert.equal(index.recentBefore(undefined,1)[0].id,'revoked');
});

test('bounded recent collection uses real timestamps and first insertion order',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert({...turn('a','甲'),time:100});
  index.upsert({...turn('b','乙'),time:100});
  index.upsert({...turn('q','问'),time:100});
  index.upsert({...turn('c','丙'),time:100});
  index.upsert({...turn('d','早期补录'),time:90});
  index.upsert({...turn('b','乙的修订',2),time:100});
  assert.deepEqual(index.recentBefore(index.get('q'),3).map(t=>t.id),['d','a','b']);
  assert.deepEqual(index.recentBefore(index.get('q'),2).map(t=>t.id),['a','b']);
  assert.equal(index.recentBefore(index.get('q'),1)[0].text,'乙的修订');
});

test('first insertion order travels with the indexed turn object and survives revisions',()=>{
  const index=new RealtimeReplyRetriever('local');
  const a={...turn('a','甲'),time:5}, b={...turn('b','乙'),time:5};
  index.upsert(b);index.upsert(a);
  index.upsert({id:'b',text:'乙的修订',time:5,revision:2,speaker:'other'});
  assert.equal(index.get('a').order,1);
  assert.equal(index.get('b').order,0);
  assert.equal(index.get('b').text,'乙的修订');
});

test('long queries keep BM25 order and honor exclusions, revisions and boundaries',()=>{
  const index=new RealtimeReplyRetriever('local');
  for(let i=0;i<40;i++) index.upsert(turn(String(i),i===0?'orchard apple':'apple'));
  index.upsert(turn('future','pear'));
  index.upsert(turn('1','pear',2));
  const query='orchard apple pear '+Array.from({length:300},(_,i)=>'term'+i).join(' ');
  assert.deepEqual(index.search(query,new Set(['2']),undefined,index.get('future')).turns.map(t=>t.id),
    ['0','3','4','5','6','7']);
});

test('identical texts count separately in BM25 and retain independent vector ranks',()=>{
  const index=new RealtimeReplyRetriever('local');
  const positive=Array(384).fill(1), negative=Array(384).fill(-1);
  for(let i=0;i<40;i++){
    const id=String(i);
    index.upsert(turn(id,i===39?'rare':'common'));
    index.acceptVector(id,1,'local',i===28?positive:negative);
  }
  const ids=vector=>index.search('common rare',new Set(),vector).turns.map(t=>t.id);
  assert.deepEqual(ids(),['0','1','2','3','4','39']);
  assert.deepEqual(ids(positive),['0','1','2','3','28','39']);
});
