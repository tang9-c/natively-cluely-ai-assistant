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
