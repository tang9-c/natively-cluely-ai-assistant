import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const { prepareContext,stillAllowed } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyContext.ts');
const { applyQCloudInputBudget,QCLOUD_INPUT_TOKEN_BUDGETS:budgets } = loadReplyModule('electron/llm/QCloudRequestPolicy.ts');
const turn = (id,text) => ({id,text,time:1,revision:1,speaker:'other'});
const input = { mode:'FDE',current:turn('private-id','这个呢？'),recent:[turn('a','乙单联调')],
  history:[turn('b','乙单改为六月十二日')],allowed:s=>s.id!=='secret',
  materials:['secret','public'].map(id=>({kind:'reference_files',revision:1,id,text:id==='secret'?'内部底价':'联调说明'})) };
test('wire budget and permissions',()=>{
  for (const n of [4000,8000,16000]) assert.match(prepareContext(input,n).prompt,/改为六月十二日/);
  const p=prepareContext(input);
  assert.doesNotMatch(p.prompt,/内部底价|private-id/);
  assert.deepEqual(p.scopes,['transcript','reference_files']);
  assert.equal(stillAllowed(p,s=>s.kind!=='reference_files'),false);
  assert.equal(prepareContext({...input,current:turn('x','中'.repeat(9000))}),null);
  assert.equal(applyQCloudInputBudget(p.prompt,'realtime_reply').text,p.prompt);
  assert.deepEqual([budgets.dynamic_action,budgets.realtime_answer,budgets.meeting_summary,budgets.post_call,budgets.realtime_reply],[2000,3000,12000,6000,8000]);
});

test('trim unrelated history before dropping a question, never split a correction',()=>{
  const huge=turn('noise','跑题'.repeat(6000));
  const req={...input,current:turn('q','交货日期？'),recent:[],
    history:[huge,turn('a','周一交货。'),turn('b','更正，周五交货。')]};
  const p=prepareContext(req);
  assert.deepEqual(Object.values(JSON.parse(p.prompt.split('\n').at(-1)).history).map(x=>x.text),
    ['周一交货。','更正，周五交货。']);
  assert.equal(p.sent.get('s1').id,'a');
  assert.equal(prepareContext({...req,history:[turn('old','交货'+huge.text),turn('new','更正，周五交货。')]}),null);
});

test('budget trimming cannot separate an approval from a multi-sentence revocation',()=>{
  const req={...input,current:turn('q','我方已批的项目有哪些？'),recent:[],materials:[],
    history:[turn('a','我方已批准派车。'),turn('b','再补充一点。派车的批准已撤销。')]};
  const full=prepareContext(req);
  const budget=applyQCloudInputBudget(full.prompt,'realtime_reply').estimatedTokens;
  assert.equal(prepareContext(req,budget-1),null);
});

test('fitting history needs no pairwise eviction checks, overflow still protects corrections',()=>{
  const policy=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  let comparisons=0;
  const {prepareContext:prepare}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyContext.ts',{
    './RealtimeReplyPolicy':{...policy,indexedMaterialConflict:(a,b)=>{comparisons++;return policy.indexedMaterialConflict(a,b);}},
  });
  const history=[turn('a','会议在周一。'),turn('b','更正，会议在周五。')];
  const req={...input,history,recent:[],materials:[]};
  const full=prepare(req);
  assert.deepEqual([...full.sent.values()].map(s=>s.id),['a','b','private-id']);
  assert.equal(comparisons,0);
  const budget=applyQCloudInputBudget(full.prompt,'realtime_reply').estimatedTokens;
  assert.equal(prepare(req,budget-1),null);
  assert.ok(comparisons>0);
  const large={kind:'reference_files',id:'oversize',revision:1,text:'无关'.repeat(1300)};
  assert.deepEqual(prepare({...req,materials:[large]}),full);
});

test('same file corrections survive deduplication and cannot be truncated into a stale answer',()=>{
  const {parseReply}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  const texts=['标准版支持离线导出。','更正，标准版不支持离线导出。'];
  const req={...input,current:turn('q','标准版支持离线导出吗？'),history:[],recent:[],
    materials:texts.map((text,chunkIndex)=>({id:'file',revision:1,kind:'reference_files',text,chunkIndex}))};
  const p=prepareContext(req);
  assert.deepEqual(Object.values(JSON.parse(p.prompt.split('\n').at(-1)).materials),texts);
  assert.deepEqual(parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:texts[0],sourceIds:['m1']}),p.sent)?.sourceIds,['m1']);
  assert.equal(prepareContext({...req,materials:[req.materials[0],{...req.materials[1],text:texts[1]+'中'.repeat(4000)}]}),null);
});

test('conflicting authorized files stay together or are rejected, including a tight budget',()=>{
  const {parseReply}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
  const materials=['蓝鲸馆的会场租金为两千元。','蓝鲸馆的会场租金为三千元。'].map((text,i)=>({
    id:'file'+i,kind:'reference_files',text,revision:1,chunkIndex:0
  }));
  const req={...input,current:turn('q','蓝鲸馆的会场租金是多少？'),history:[],recent:[],materials};
  const p=prepareContext(req);
  for(const [i,source] of materials.entries()){
    assert.deepEqual(parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:source.text,
      sourceIds:['m'+(i+1)]}),p.sent)?.sourceIds,['m'+(i+1)]);
  }
  const {estimateQCloudInputTokens}=loadReplyModule('electron/llm/QCloudRequestPolicy.ts');
  const single=prepareContext({...req,materials:materials.slice(0,1)});
  assert.equal(prepareContext(req,estimateQCloudInputTokens(single.prompt)),null);
});
