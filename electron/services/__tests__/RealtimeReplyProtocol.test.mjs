import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {parseReply,selectRequest,replyInstructions} = loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
const {prepareContext}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyContext.ts');
const row = {id:'private',time:1,speaker:'unknown',revision:7,text:'蓝鲸馆租金是两千元。'};
const current={...row,id:'secret',time:2,text:'张经理，请翻页。贵方，租场地多少钱？'};
const p=prepareContext({mode:'general',current,history:[row],recent:[],allowed:()=>true,materials:[]});
const answer={shouldRespond:true,evidence:'confirmed',reply:'  场租两千。',sourceIds:['s1']};
const parse=x=>parseReply(JSON.stringify({...answer,...x}),p.sent);
test('free paraphrase is unchanged, no extra fields, prompt injection or made-up identifiers',()=>{
  assert.deepEqual(parse({}),answer);
  for(const patch of [{debug:1},{reply:' '},{shouldRespond:1},{sourceIds:['q']},{sourceIds:['s1','s1']},
    {sourceIds:[]},{sourceIds:['m1']},{evidence:'not_required'},{sourceIds:[1]},
    {evidence:'insufficient',sourceIds:undefined}]) assert.equal(parse(patch),null);
  const silence={shouldRespond:false,reply:'',evidence:'not_required',sourceIds:[]};
  assert.deepEqual(parse(silence),silence);
  assert.equal(parse({...silence,reply:'不可见'}),null);
  assert.doesNotMatch(replyInstructions('general'),/必须直接复制/);
});
test('intact handoff, current speech and revisioned anonymous context',()=>{
  assert.equal(selectRequest(current,['张经理']),current.text);
  assert.equal(selectRequest({...current,text:'张经理，您确认一下。'},['张经理']),null);
  const wire=JSON.parse(p.prompt.split('\n').at(-1));
  assert.equal(wire.q,current.text);
  assert.equal(wire.history.s1.revision,7);
  assert.equal(wire.current.speaker,'unknown');
  assert.equal(wire.current.revision,7);
  assert.doesNotMatch(p.prompt,/private|secret/);
});
