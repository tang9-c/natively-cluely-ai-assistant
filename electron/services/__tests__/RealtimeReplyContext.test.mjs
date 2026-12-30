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

test('budget removes whole oldest turns and preserves the current utterance and exact source IDs',()=>{
  const newer=turn('new','更正，周五交货。');
  const older=turn('old','周一交货。');
  const huge=turn('noise','额外记录'.repeat(6000));
  const req={...input,current:turn('q','交货日期？'),recent:[],materials:[],history:[huge,older,newer]};
  const wire=p=>JSON.parse(p.prompt.split('\n').at(-1));
  const trimmed=prepareContext(req);
  assert.deepEqual(Object.values(wire(trimmed).history).map(t=>t.text),[older.text,newer.text]);
  assert.deepEqual([...trimmed.sent.values()].map(t=>t.id),['old','new','q']);
  assert.equal(wire(trimmed).q,'交货日期？');
  const budget=applyQCloudInputBudget(trimmed.prompt,'realtime_reply').estimatedTokens;
  const smaller=prepareContext(req,budget-1);
  assert.deepEqual(Object.values(wire(smaller).history).map(t=>t.text),[newer.text]);
  assert.equal(smaller.sent.get('s1').id,'new');
  assert.equal(smaller.sent.has('s2'),false);
});

test('mode context uses the reference scope without an evidence ID and leaves room for the complete question', () => {
  const request = {...input, materials: [], modeContext: '会中以交付负责人身份回应'};
  const prepared = prepareContext(request);
  assert.equal(JSON.parse(prepared.prompt.split('\n').at(-1)).modeContext, request.modeContext);
  assert.deepEqual(prepared.scopes, ['transcript', 'reference_files']);
  assert.deepEqual([...prepared.sent.keys()], ['s1', 's2', 'q']);
  const oversized = prepareContext({...request, modeContext: '中'.repeat(3000)});
  assert.deepEqual(oversized, prepareContext({...request, modeContext: undefined}));
});

test('an oversized lexical leader leaves room for shorter history and keeps exact references',()=>{
  const small={...turn('small','货物周五交付。'),time:1};
  const huge={...turn('huge','中'.repeat(9000)),time:2};
  const newest={...turn('newest','以交付单为准。'),time:3};
  const req={...input,current:turn('q','几点交货？'),recent:[newest],history:[small,huge],materials:[],lexicalFirstId:'huge'};
  const p=prepareContext(req);
  assert.deepEqual([...p.sent.values()].map(row=>row.id),['small','newest','q']);
  assert.equal(p.firstHistoryTime,1);
  assert.equal(prepareContext({...req,allowed:row=>row.id!=='huge'}),null);
});

test('same-time turns keep first-index order regardless of input order',()=>{
  const a={...turn('a','甲'),time:5,order:0};
  const b={...turn('b','乙'),time:5,order:1};
  const q={...turn('q','几点交货？'),time:9};
  const p=prepareContext({...input,current:q,recent:[],history:[b,a]});
  const history=Object.values(JSON.parse(p.prompt.split('\n').at(-1)).history);
  assert.deepEqual(history.map(t=>t.text),['甲','乙']);
});

test('all selected material chunks are sent together or omitted together when over budget',()=>{
  const texts=['标准版支持离线导出。','更正，标准版不支持离线导出。'];
  const req={...input,current:turn('q','标准版支持离线导出吗？'),history:[],recent:[],
    materials:texts.map((text,chunkIndex)=>({id:'file',revision:1,kind:'reference_files',text,chunkIndex}))};
  const p=prepareContext(req);
  assert.deepEqual(Object.values(JSON.parse(p.prompt.split('\n').at(-1)).materials),texts);
  assert.deepEqual(p.scopes,['transcript','reference_files']);
  const oversized={...req.materials[1],text:texts[1]+'中'.repeat(4000),id:'other'};
  const trimmed=prepareContext({...req,materials:[req.materials[0],oversized]});
  assert.deepEqual(trimmed,prepareContext({...req,materials:[]}));
  const copy={...req.materials[0]};
  assert.deepEqual(prepareContext({...req,materials:[copy,...req.materials]}),p);
  assert.equal(prepareContext({...req,materials:[{...copy,text:'与原版本不符'},...req.materials]}),null);
});
