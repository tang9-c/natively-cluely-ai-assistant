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
    './RealtimeReplyPolicy':{...policy,indexMaterial:text=>{parsed++;return policy.indexMaterial(text)}},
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

test('a revocation outside the ranked candidates still triggers evidence overflow',()=>{
  const index=new RealtimeReplyRetriever('local');
  for(let i=0;i<31;i++) index.upsert(turn(String(i),'我方已批准派车。'));
  const search=()=>index.search('批准派车',new Set());
  assert.equal(search().turns.length,6);
  index.upsert(turn('revoked','派车的批准已撤销。',2));
  assert.deepEqual(search(),{path:'bm25',overflow:true,turns:[]});
});

test('only earlier turns can be corrected when timestamps tie',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('early','周一开会。'));
  index.upsert(turn('edit','更正，周三。'));
  index.upsert(turn('new','周五交货。'));
  for(let i=1;i<=5;i++) index.upsert(turn(String(i),'交货批次'+i+'请核实。',i+1));
  const ids=query=>index.search(query,new Set()).turns.map(t=>t.id);
  assert.deepEqual(ids('交货'),['new','1','2','3','4','5']);
  assert.deepEqual(ids('开会'),['early','edit']);
});

test('a chain of recovered statements is deduplicated and respects the six-turn limit',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('a','我方已批准派车。'));
  index.upsert(turn('b','派车的批准已撤销。我方已批准采购。'));
  index.upsert(turn('c','采购的批准已撤销。'));
  const query=()=>index.search('派车',new Set());
  assert.deepEqual(query().turns.map(t=>t.id),['a','b','c']);
  for(let i=0;i<4;i++) index.upsert(turn(String(i),'派车安排。'));
  assert.equal(query().overflow,true);
  index.remove('c');
  assert.equal(query().turns.length,6);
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

test('a repeated field still includes the latest source even when the value is unchanged',()=>{
  const index=new RealtimeReplyRetriever('local');
  index.upsert(turn('first','甲单报价三万。'));
  index.upsert({...turn('latest','甲单报价三万。',2),speaker:'me'});
  const positive=Array(384).fill(1);
  index.acceptVector('first',1,'local',positive);
  index.acceptVector('latest',2,'local',Array(384).fill(-1));
  const result=index.search('费用',new Set(),positive);
  assert.deepEqual(result.turns.map(t=>t.id),['first','latest']);
});

test('statement indexing retains each kind of fact conflict in either order',()=>{
  const {materialConflict}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  for (const [a,b] of [
    ['董事会批准了申请。','董事会否决了申请。'],
    ['服务通过。','服务未通过。'],
    ['平台允许导出。','平台仅允许查询。'],
    ['我方已批准派车。','派车的批准已撤销。'],
    ['甲单报价三万。','甲单报价五万。'],
  ]) {
    assert.ok(materialConflict('另有一项。'+a,b));
    assert.ok(materialConflict(b,'另有一项。'+a));
  }
});
