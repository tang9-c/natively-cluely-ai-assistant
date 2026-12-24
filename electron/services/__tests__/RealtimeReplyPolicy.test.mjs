import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const { selectRequest, parseReply, replyInstructions } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyPolicy.ts');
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

test('equivalent wording preserves the whole decision and all its constraints',()=>{
  const check=(text,reply)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']}),
    new Map([['s1',{text}]]));
  const pairs=[
    ['海岚二期最终核定的是含税总价七万六千元。','海岚二期最终核定的含税总价是七万六千元。'],
    ['财务书面拒绝了青禾门店的月结申请。','财务书面拒绝青禾门店的月结申请。'],
    ['安全组不允许公网直连制品库。','安全组禁止公网直连制品库。'],
    ['沙箱回调端口已改成9443。','沙箱回调端口改为9443了。'],
  ];
  for(const [source,reply] of pairs) assert.equal(check(source,reply)?.reply,reply);
  for(const [source,reply] of [
    [pairs[0][0],'海岚二期最终核定的未税总价是七万六千元。'],
    [pairs[0][0],'海岚二期最终核定的含税总价是七万六千元每年。'],
    [pairs[1][0],'青禾门店书面拒绝财务的月结申请。'],
    [pairs[2][0],'安全组允许公网直连制品库。'],
    [pairs[2][0],'安全组禁止内网直连制品库。'],
    [pairs[3][0],'生产回调端口改为9443了。'],
    ['尚未批准降价。','否决了降价。'],
    ['不禁止拍摄。','不允许拍摄。'],
    ['如果对方拒绝了延期，就暂停。','如果对方拒绝延期，就暂停。'],
    ['预计改为周三。','已改为周三。'],
    ['我方可以明天送货。','我方可以明天送货。'],
  ]) assert.equal(check(source,reply),null,reply);
});

test('paraphrases still require an active exact source, not a prompt or pending proposal',()=>{
  const reply='理事会否决涨价动议。';
  const check=(text,sourceIds,more=[])=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply,sourceIds}),
    new Map([['s1',{text}],...more,['q',{text:'理事会否决了涨价动议吗？'}]]));
  const source='理事会否决了涨价动议。';
  for (const ids of [[],['q'],['s2'],['s1','s1']]) assert.equal(check(source,ids),null);
  assert.equal(check(source,['s1'],[['s2',{text:'撤回上一条。'}]]),null);
  assert.equal(check('理事会尚未表决涨价动议。',['s1']),null);
  assert.equal(check('理事会否决了降价动议。',['s1']),null);
  assert.equal(check(source,['s1'])?.reply,reply);
});

test('an exact negative capability cannot be reported as an unknown',()=>{
  const check=(source,q)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:'导入能力尚未确认。',sourceIds:[]}),
    new Map([['s1',{text:source}],['q',{text:q}]]));
  assert.equal(check('边缘版本不支持离线导入证书。','边缘版本支持离线导入证书吗？'),null);
  assert.ok(check('边缘版本不支持离线导入证书。','企业版本支持离线导入证书吗？'));
  assert.ok(check('尚未确认是否支持导入。','支持导入吗？'));
  assert.ok(check('不支持批量导出。','支持批量导入吗？'));
  assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',reply:'交易丢失的具体影响范围是多少？'}),new Map()),null);
});

test('insufficient replies name the unresolved outcome without assuming approval or a promise',()=>{
  const check=(reply,q='可以承诺周五交付吗？')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]
  }),new Map([['q',{text:q}]]));
  for (const reply of ['具体事项尚未确认。','尚未确认。','相关情况还没确定。','能否周五交付尚未确认但我们一定送到。',
    '已批准免费交付的时间尚未确定。','周五一定交付的细节尚未确认。','我方会安排加急的费用未确认。',
    '订单已经发货的时间还没确认。','可以承诺周五交付吗？']) assert.equal(check(reply),null,reply);
  for (const reply of ['能否在周五交付尚未确认。','交付日期还没确定。','是否免收运费尚未确认。'])
    assert.equal(check(reply)?.reply,reply);
  assert.equal(check('可以延期吗？','可以延期吗？'),null);
  assert.ok(check('现场能停机多久？','重启会影响生产。'));
});

test('compact prompt keeps the response contract within its instruction budget',()=>{
  const {estimateQCloudInputTokens}=loadReplyModule('electron/llm/QCloudRequestPolicy.ts');
  for (const mode of ['sales','fde','general','custom']) {
    const prompt=replyInstructions(mode);
    assert.ok(estimateQCloudInputTokens(prompt)<=400);
    const examples=prompt.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
    assert.deepEqual(examples.map(e=>[e.shouldRespond,e.evidence]),[
      [true,'not_required'],[true,'confirmed'],[true,'insufficient'],[true,'insufficient'],[false,'not_required'],
    ]);
    for (const example of examples) {
      assert.equal(Boolean(example.reply),example.shouldRespond);
      assert.ok(Array.isArray(example.sourceIds));
      assert.equal(example.sourceIds.length>0,example.evidence==='confirmed');
    }
    assert.ok(prompt.endsWith(JSON.stringify(mode)));
  }
});
