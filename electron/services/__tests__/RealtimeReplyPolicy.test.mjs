import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const { selectRequest, parseReply } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
test('address, handoff, withdrawal and shared microphone', () => {
  const select = text => selectRequest({text,speaker:'unknown'}, ['小王']);
  assert.equal(select('小王，你报一下库存。'), null);
  assert.equal(select('小王先等一下，供应商请回答。'), '供应商请回答。');
  assert.equal(select('上一题不用回答了，交付时间确定了吗？'), '交付时间确定了吗？');
  assert.equal(select('这块风险太大了。'), '这块风险太大了。');
  assert.equal(select('找到了，不用回答了。'),null);
});
test('references cannot authorize a new commitment', () => {
  const check = (reply,evidence='confirmed',sourceIds=['s1'],text='一小时内响应。') =>
    parseReply(JSON.stringify({shouldRespond:true,evidence,reply,sourceIds}),new Map([['s1',{text}]]));
  for (const label of ['insufficient','not_required']) assert.ok(check('冷库一次能放多少箱？',label,[]));
  assert.equal(check('可以保证一小时修复。'),null);
  assert.equal(check('已经寄出。','confirmed',['s1'],'已批准寄出。'),null);
  assert.equal(check('我来帮您核实。','insufficient',[]),null);
  assert.equal(check('报价八万，含税吗？','insufficient',[]),null);
  assert.equal(check('可以免费安装。','confirmed',['s1'],'客户希望免费安装。'),null);
  assert.equal(parseReply('"好的"',new Map()),null);
});

test('frozen regression examples are separate from acceptance', async()=>{
  const {readFile}=await import('node:fs/promises');
  for(const row of JSON.parse(await readFile('tests/fixtures/realtime-reply/regression.json','utf8')))
    assert.equal(selectRequest({speaker:'unknown',text:row.question},row.thirdParties),row.expected);
});

test('allow grammatical variants without losing qualifiers, block outdated claims and leading questions',()=>{
  const ask=(reply,evidence='confirmed',sourceIds=['s1'],more=[])=>parseReply(JSON.stringify({
    shouldRespond:true,reply,evidence,sourceIds
  }),new Map([['s1',{text:'试验组温度已改为18度。'}],...more]));
  assert.ok(ask('试验组温度改为了18度。'));
  assert.equal(ask('温度改为了18度。'),null);
  assert.equal(ask('试验组温度已改为18度。','confirmed',['s1'],[['s2',{text:'更正，改为15度。'}]]),null);
  assert.equal(ask('既然已经批准退款了还需发票吗？','not_required',[]),null);
  assert.equal(ask('我下周去现场安装可以吗？','not_required',[]),null);
  assert.equal(ask('尚未通过验收。','insufficient',[]),null);
  assert.ok(ask('对接时间还没确认。','insufficient',[]));
});
test('explicit transfer separates a named third party and rejects presupposed approval',()=>{
  const select=text=>selectRequest({text,speaker:'other'},['小王']);
  assert.equal(select('小王，你报一下库存，接下来请贵司说说交货时间？'),'请贵司说说交货时间？');
  assert.equal(select('小王，你报一下库存，你们能按期交货吗？'),'你们能按期交货吗？');
  assert.equal(select('小王，你们查过库存吗？'),null);
  assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',reply:'按已批准的八万报价签约吗？'}),new Map()),null);
});
