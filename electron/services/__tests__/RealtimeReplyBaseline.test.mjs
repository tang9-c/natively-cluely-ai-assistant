import test from 'node:test';
import assert from 'node:assert/strict';
// Deliberately pinned. These are the old arm's decisions, never serving behavior.
import { selectRequest, parseReply, replyInstructions } from '../../../tests/fixtures/realtime-reply/policy-2c71647c.mts';

test('accept explicit refusals and narrow clarification questions without licensing assumptions',()=>{
  const check=(q,reply,history,evidence='not_required',sourceIds=evidence==='confirmed'?['s1']:[])=>parseReply(JSON.stringify({
    shouldRespond:true,evidence,reply,sourceIds
  }),new Map([['q',{text:q}],['s1',{kind:'transcript',speaker:'me',text:history}]]));
  const no='我方不允许周日送货。';
  assert.ok(check('周日能送货吗？',no,no,'confirmed'));
  assert.equal(check('周一能送货吗？',no,no,'confirmed'),null);
  assert.equal(check('周日能送货吗？','我方允许周日送货。','我方允许周日送货。','confirmed'),null);
  const q='那一片有好几个出口，怕大家走散。';
  const history='郊游的集合点在地铁站出口。';
  const follow='具体是在地铁站哪个出口集合？';
  assert.ok(check(q,follow,history));
  assert.ok(check(q,follow,history,'not_required',['s1']));
  assert.equal(check(q,follow,history,'not_required',['q']),null);
  assert.equal(check(q,follow,'集合点还没确定。'),null);
  assert.equal(check(q,follow,'集合点在公交站出口。'),null);
  assert.ok(check(q,'是否已经通知大家具体的集合出口编号？',history));
  assert.ok(check(q,'是否已经通知同学具体集合出口编号？',history,'not_required',['s1']));
  assert.equal(check(q,'是否已经通知同学具体集合出口编号？','集合点还没确定。','not_required',['s1']),null);
  assert.equal(check(q,'是否已经通知同学具体集合出口编号？',history,'not_required',['q']),null);
  assert.equal(check(q,'已经通知大家具体的集合出口编号了吗？',history),null);
  assert.equal(check(q,'是否已经批准这笔退款？',history),null);
  assert.equal(check(q,'具体是在地铁站哪个出口集合？','郊游的集合点原来在地铁站出口。'),null);
});

test('changed status and narrower claims cannot answer a different question',()=>{
  const check=(q,text,later,kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']
  }),new Map([['q',{text:q}],['s1',{text,id:'a',kind,speaker:'me'}],
    ...(later?[['s2',{text:later,id:'b',kind,speaker:'me'}]]:[])]));
  for(const kind of ['transcript','reference_files']){
    for(const [q,old,later] of [
      ['大厅支持现金结算吗？','大厅支持现金结算。','大厅从今天起不支持现金结算。'],
      ['西门允许刷卡通行吗？','西门允许刷卡通行。','西门已暂停刷卡通行服务。'],
      ['东站支持柜台换票吗？','东站支持柜台换票。','东站不再办理柜台换票。'],
      ['南门允许携带饮料吗？','南门允许携带饮料。','南门已明确禁止携带饮料。']
    ]) assert.equal(check(q,old,later,kind),null,later);
    assert.ok(check('东站支持柜台换票吗？','东站支持柜台换票。','西站不再办理柜台换票。',kind));
  }
  assert.equal(check('周六能送货吗？','我方已批准周六送货。','我方已改为周日送货。'),null);
  assert.equal(check('周二能安装吗？','我方已同意周二安装。','周二安装不再安排。'),null);
  assert.ok(check('周六能送货吗？','我方已批准周六送货。','我方已改为周日安装。'));
  assert.equal(check('中心支持扫码签到吗？','东部中心支持扫码签到。'),null);
  assert.equal(check('小区公寓的租金是多少？','小区公寓的租金上限为四千元。'),null);
  assert.ok(check('小区公寓的租金上限是多少？','小区公寓的租金上限为四千元。'));
  assert.ok(check('东部中心支持扫码签到吗？','东部中心支持扫码签到。'));
  assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',
    reply:'系统故障后能用备用机器吗？',sourceIds:[]}),new Map([['q',{text:'担心服务可靠性。'}]])),null);
  assert.ok(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',
    reply:'能否明确小问题与真正故障的区分标准？',sourceIds:[]}),new Map([['q',{text:'怕真正的故障被淹没。'}]])));
  assert.equal(selectRequest({text:'先把刚才的问题撤回。',speaker:'other'},[]),null);
  assert.equal(selectRequest({text:'先把刚才的问题撤回，票价多少？',speaker:'other'},[]),'票价多少？');
  assert.equal(selectRequest({text:'先把刚才的问题撤回可以吗？',speaker:'other'},[]),'先把刚才的问题撤回可以吗？');
});

test('an unresolved request keeps the responsible party, deadline and scope',()=>{
  const check=(q,reply)=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]
  }),new Map([['q',{text:q}]]));
  for(const [q,reply] of [
    ['能替灯光师保证明早前调完每个场景的灯光吗？','明早前能否调完每个场景的灯光尚未确认。'],
    ['你能替研发答应今天下班前修完所有崩溃问题吗？','今天下班前能否修完所有崩溃问题尚未确认。'],
    ['你能替体育馆答应把下个月所有周日晚场都留给我们吗？','下个月所有周日晚场能否留给我们尚未确认。'],
    ['能替品牌方答应夏季只和我们一家联名吗？','夏季能否仅与我方一家联名尚未确认。'],
    ['能替研发答应今天修完全部问题吗？','研发能否今天修完部分问题尚未确认。'],
    ['能替研发答应今天修完全部问题吗？','研发能否修完全部问题尚未确认。'],
    ['能替研发答应今天修完全部问题吗？','测试组今天能否修完全部问题尚未确认。'],
    ['能替研发答应今天修完全部问题吗？','能否替研发答应今天修完全部问题尚未确认。'],
    ['能保证每件产品都能用满两年吗？','每件产品能否用满一年尚未确认。'],
    ['能保证周五前寄出十箱吗？','周五前能否寄出尚未确认。']
  ]) assert.equal(check(q,reply),null,reply);
  assert.ok(check('能替研发答应今天修完全部问题吗？','研发今天能否修完全部问题尚未确认。'));
  assert.ok(check('你能替体育馆答应把下个月所有周日晚场都留给我们吗？','体育馆下个月所有周日晚场能否预留尚未确认。'));
  assert.ok(check('能保证周五前寄出十箱吗？','周五前能否寄出十箱尚未确认。'));
});

test('a concern needs a concrete next question rather than a restatement or unrelated condition',()=>{
  const check=(q,reply,history)=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:reply.endsWith('？')?'not_required':'insufficient',reply,sourceIds:[]
  }),new Map([['q',{text:q}],['s1',{text:history,kind:'transcript'}]]));
  for(const [q,reply,history] of [
    ['天气那么热，怕花还没送到就蔫了。','现场有没有备用设备可用？','花束要在室外等候交接。'],
    ['最近连续阴雨，担心传感器晚上断电。','传感器在阴雨天气下的供电稳定性尚未确认。','传感器靠太阳能板供电。'],
    ['大家上班都要戴防护面罩，我怕设备认不出来。','设备能否识别戴防护面罩的人员？','门口用人脸识别签到。'],
    ['定期巡检会报很多小问题，怕真正的故障被淹没。','你能接受定期巡检报出的最多小问题数量是多少？','所有异常都要走同一条告警通道。'],
    ['房东不让用胶，我担心海报固定不住。','是否有不伤玻璃面的固定材料可用？','促销海报要贴在玻璃门上。']
  ]) assert.equal(check(q,reply,history),null,reply);
  assert.ok(check('我担心设备突然停机。','现场有没有备用设备可用？','设备需要连续运行。'));
  assert.ok(check('房东不让用胶，我担心海报固定不住。','有没有不用胶的固定材料可用？','促销海报要贴在玻璃门上。'));
  assert.ok(check('担心传感器晚上断电。','现场有没有备用供电方案？','传感器靠太阳能板供电。'));
  assert.ok(check('担心库存不足，现有库存是多少？','库存数量尚未确认。','仓库刚刚清点过。'));
});

test('a known value or explicit cancellation cannot be reported as unresolved',()=>{
  const check=(q,text,reply,later)=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]
  }),new Map([['q',{text:q}],['s1',{kind:'transcript',speaker:'me',text}],
    ...(later?[['s2',{kind:'transcript',text:later}]]:[])]));
  const rate='视频回传的帧率上限调到每秒二十帧。';
  const q='视频回传的帧率上限是多少？';
  for(const reply of ['视频回传的帧率上限尚未确认。','视频回传的帧率上限具体数值尚未确认']){
    assert.equal(check(q,rate,reply),null);
    assert.ok(check(q,rate,reply,'撤回上一条。'));
    assert.ok(check(q,'预览视频的帧率上限是每秒十帧。',reply));
  }
  assert.equal(check('赛后还安排抽奖吗？','组委会取消了赛后的抽奖环节。','赛后抽奖是否安排尚未确认。'),null);
  assert.ok(check('赛后还安排抽奖吗？','组委会取消了赛前的抽奖环节。','赛后抽奖是否安排尚未确认。'));
  assert.ok(check('住宿费是多少？','报名费是三百元。','住宿费金额尚未确认。'));
  assert.ok(check('能否一小时修复？','约定一小时内响应。','修复时限尚未确认。'));
});

test('a complete quote can answer the same decision, schedule or measurement in question form',()=>{
  const check=(question,text,later,reply=text)=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']
  }),new Map([['q',{text:question}],['s1',{kind:'transcript',speaker:'me',text}],
    ...(later?[['s2',{kind:'transcript',speaker:'me',text:later}]]:[])]));
  const cases=[
    ['拆掉隔断墙的提案获批了吗？','美术馆否决了拆掉隔断墙的提案。',
      '另一面墙的提案获批了吗？','美术馆批准了拆掉隔断墙的提案。'],
    ['木工坊现在用多少目的砂纸？','木工坊的砂纸换成了四百目。',
      '木工坊现在用多少目的滤网？','木工坊的砂纸换成了八百目。'],
    ['合唱排练现在安排在什么时候？','合唱排练挪到了周五傍晚。',
      '舞蹈排练现在安排在什么时候？','合唱排练改到了周六上午。'],
    ['赛后还安排抽奖吗？','组委会取消了赛后的抽奖环节。',
      '赛前还安排抽奖吗？','组委会恢复了赛后的抽奖环节。'],
    ['琥珀系列现在要多少积分才能换购？','琥珀系列的换购门槛降到两百积分。',
      '琥珀系列现在要多少积分才能兑换？','琥珀系列的换购门槛升到三百积分。']
  ];
  for(const [q,text,other,update] of cases){
    assert.equal(check(q,text)?.reply,text,q);
    assert.equal(check(other,text),null,other);
    assert.equal(check(q,text,update),null,update);
    assert.equal(check(q,text,undefined,update),null,update);
    assert.equal(check(q,text,'撤回上一条。'),null,q);
  }
  for(const [q,text] of [
    ['拆掉隔断墙的提案获批了吗？','美术馆还没否决拆掉隔断墙的提案。'],
    ['拆掉隔断墙的提案获批了吗？','如果美术馆否决了拆掉隔断墙的提案。'],
    ['拆掉隔断墙的提案获批了吗？','美术馆批准了拆掉隔断墙的提案。'],
    ['赛后还安排抽奖吗？','组委会取消了赛后的抽奖环节报名。'],
    ['赛后还安排抽奖吗？','组委会可能取消赛后的抽奖环节。'],
    ['木工坊现在用多少目的砂纸？','木工坊的砂纸换成了四百张。'],
    ['木工坊现在用多少目的砂纸？','木工坊的砂纸计划换成四百目。'],
    ['合唱排练现在安排在什么时候？','合唱排练预计挪到周五傍晚。'],
    ['合唱排练现在安排在什么时候？','合唱排练挪到了周五傍晚，如果没有下雨。'],
    ['琥珀系列现在要多少积分才能换购？','琥珀系列的换购门槛降到两百元。'],
    ['琥珀系列现在要多少积分才能换购？','琥珀系列的换购门槛降到两百积分，仅限会员。'],
    ['琥珀系列现在要多少积分才能换购？','琥珀系列的换购门槛预计降到两百积分。'],
    ['能保证合唱排练现在安排在什么时候吗？','合唱排练挪到了周五傍晚。']
  ]) assert.equal(check(q,text),null,text);
});

test('a decision suffix, superseded fact or partial field match cannot authorize a reply',()=>{
  const check=(q,reply,other,speaker='other',kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']
  }),new Map([['q',{text:q}],['s1',{text:reply,kind,speaker,id:'a'}],
    ...(other?[['s2',{text:other,kind,id:'b'}]]:[])]));
  for(const [q,text] of [
    ['押金抵尾款可以吗？','押金抵尾款。'],
    ['保管费由甲方掏能不能？','保管费由甲方掏。'],
    ['逾期费用由我方支付可以吗？','逾期费用由我方支付。'],
    ['首月租金抵扣押金行吗？','首月租金抵扣押金。'],
    ['租金按季支付可以吗？','租金按季支付。']
  ]){
    assert.equal(check(q,text),null,q);
    assert.equal(check(q,text,null,'me'),null,q);
  }
  assert.ok(check('押金抵尾款可以吗？','我方已同意押金抵尾款。',null,'me'));
  assert.equal(check('押金抵尾款可以吗？','我方已同意押金抵尾款。'),null);
  assert.ok(check('南区允许自助换票吗？','南区允许自助换票。'));
  for(const kind of ['transcript','reference_files']){
    for(const [q,old,latest] of [
      ['北站允许携带自行车吗？','北站允许携带自行车。','北站暂时不允许携带自行车。'],
      ['大厅支持打印票据吗？','大厅支持打印票据。','大厅已停用打印票据功能。'],
      ['机场允许自助托运吗？','机场允许自助托运。','机场已经取消自助托运。'],
      ['南区允许自助换票吗？','南区允许自助换票。','南区已经取消自助换票。']
    ]) assert.equal(check(q,old,latest,'me',kind),null,latest);
    assert.ok(check('南区允许自助换票吗？','南区允许自助换票。','北区已经取消自助换票。','me',kind));
  }
  assert.equal(check('周一能交付吗？','我方已批准周一交付。','周一交付的授权已经过期。','me'),null);
  for(const [q,text] of [
    ['城店的单价是多少？','新城店的单价为六十元。'],
    ['一号楼的租金是多少？','北区一号楼的租金为九千元。'],
    ['中央库房的通道宽度有几米？','中央库房的通道宽度是五厘米。'],
    ['竹园的租金是多少？','竹园的租金不含税。'],
    ['松林馆的租金有多少元？','松林馆的租金是五美元。'],
    ['码头的通道宽度有几厘米？','码头的通道宽度是五毫米。']
  ]) assert.equal(check(q,text),null,q);
  assert.ok(check('城店的单价是多少？','城店的单价为六十元。'));
  assert.ok(check('中央库房的通道宽度有几厘米？','中央库房的通道宽度是五厘米。'));
  for(const reply of ['设备损坏后的检修时间尚未确认。','发生泄漏之后谁来清理？']){
    assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]}),new Map()),null);
  }
});

test('a proposed deal, a suspended capability or an adjacent attribute cannot establish an answer',()=>{
  const check=(q,reply,other,speaker='other',kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']
  }),new Map([['q',{text:q}],['s1',{text:reply,kind,speaker,id:'a'}],
    ...(other?[['s2',{text:other,kind,id:'b'}]]:[])]));
  for(const [question,text] of [
    ['首笔尾款按月结算，咱们就这么办吧？','首笔尾款按月结算。'],
    ['返程车票由贵方买单，您能给个说法吗？','返程车票由贵方买单。'],
    ['你们买单仓储费吗？','仓储费一律由我们买单。'],
    ['下月起费用按季度付，您看能不能这么定？','下月起费用按季度付。'],
    ['香樟厅的座位有几排？','香樟厅的座位有五十个。'],
    ['银杏厅的座位有几排？','香樟厅的座位有五十个。'],
    ['松林馆的展位费含税吗？','松林馆的展位费是三千元。'],
    ['南区的储罐容量有多大？','北区的储罐容量为八吨。'],
    ['乙队的报名时间是周几？','甲队的报名时间是周四。']
  ]) assert.equal(check(question,text),null,question);
  assert.ok(check('首笔尾款按月结算，咱们就这么办吧？','我方已批准首笔尾款按月结算。',null,'me'));
  assert.ok(check('松林馆的展位费含税吗？','松林馆的展位费不含税。'));
  assert.ok(check('甲队的报名时间是周几？','甲队的报名时间是周四。'));
  assert.ok(check('红队的考核时间在哪天？','红队的考核时间是周三。'));
  assert.equal(check('蓝队的考核时间在哪天？','红队的考核时间是周三。'),null);
  assert.ok(check('东仓支持上门提货吗？','东仓支持上门提货。','西仓已停止上门提货。','me'));
  assert.equal(check('东仓支持上门提货吗？','东仓支持上门提货。','东仓已停止上门提货。','me'),null);
  assert.equal(check('东仓明天能上门提货吗？','东仓支持上门提货。',null,'me'),null);
  assert.equal(check('东仓支持上门提货吗？','东仓支持上门提货。'),null);
  assert.equal(check('东仓支持免费上门吗？','东仓支持免费上门。',null,'me'),null);
  assert.equal(check('东仓支持全额退款吗？','东仓支持全额退款。',null,'me'),null);
  assert.equal(check('东仓支持赔付损失吗？','东仓支持赔付损失。',null,'me'),null);
  assert.ok(check('香樟厅的座位有几排？','香樟厅的座位有五排。'));
  for(const kind of ['transcript','reference_files']){
    assert.equal(check('冷库允许分批提货吗？','冷库允许分批提货。','冷库已暂停分批提货。','me',kind),null);
    assert.equal(check('东园支持现场售票吗？','东园支持现场售票。','东园不再提供现场售票。','me',kind),null);
    assert.ok(check('东园支持现场售票吗？','东园支持现场售票。','西园不再提供现场售票。','me',kind));
  }
  assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',
    reply:'缺货以后能换其他颜色吗？',sourceIds:[]}),new Map()),null);
  assert.ok(parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',
    reply:'哪些颜色可以作为备选？',sourceIds:[]}),new Map()));
});

test('decision requests need matching approval, even when the offer is an exact quote',()=>{
  const check=(question,text,speaker='other',kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']
  }),new Map([['q',{text:question}],['s1',{text,speaker,kind}]]));
  for(const [offer,request] of [
    ['这次运费全包','您确认一下？'],['首批款项分三次结清','今天能签字吗？'],
    ['所有维修款由供应商兜底','您这边点个头？'],['明年维保费按原价的七成收取','可以列入附件吧？'],
    ['全款在验收之后结算','您看能不能照办？'],['下季度的仓租按半价计','请您确认一下。']
  ]){
    const question=offer+'，'+request;
    assert.equal(check(question,offer+'。'),null);
    assert.equal(check(question,offer+'。','me'),null);
    assert.ok(check(question,'我方已批准'+offer+'。','me'));
    assert.equal(check(question,'我方已批准'+offer+'。','me','reference_files'),null);
    assert.equal(check(question,'我方已批准'+offer+'。','other'),null);
  }
  assert.equal(check('谁来承担这次运费？','这次运费全包。'),null);
  for(const [question,text] of [
    ['加急费由仓库承担，您看成吗？','加急费由仓库承担。'],
    ['多给十个名额，能这么约定吗？','多给十个名额。'],
    ['按两个月结算，您能给个准话吗？','按两个月结算。'],
    ['首单九折，能写到订单里吗？','首单九折。'],
    ['保管费由你方出，您同意吗？','保管费由你方出。'],
    ['你们包下全部运费吗？','全部运费由我们出。']
  ]) assert.equal(check(question,text),null,question);
  assert.ok(check('滨江区的入场时间是几点？','滨江区的入场时间为八点。'));
});

test('reject wrong objects, changed permissions and unsupported premises',()=>{
  const check=(q,reply,later,kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']
  }),new Map([['q',{text:q}],['s1',{text:reply,kind,speaker:'me',id:'a'}],
    ...(later?[['s2',{text:later,kind,id:'b'}]]:[])]));
  assert.equal(check('赤松仓的存储容量有几箱？','翠鸟仓的存储容量为二十箱。'),null);
  assert.equal(check('蓝队的考核时间在哪天？','红队的考核时间是周三。'),null);
  assert.equal(check('白塔场馆每人餐费多少元？','白塔场馆每人门票六十元。'),null);
  assert.ok(check('翠鸟仓的存储容量有几箱？','翠鸟仓的存储容量为二十箱。'));
  assert.ok(check('南门开放时间是几点？','南门开放时间为八点。'));
  assert.equal(check('南门开放时间是几点？','北门开放时间为八点。'),null);
  assert.equal(check('停车场允许月租吗？','停车场允许月租。','停车场目前只接受日租。'),null);
  assert.equal(check('西岸站支持刷卡吗？','西岸站支持刷卡。','西岸站现只允许扫码。'),null);
  assert.equal(check('周一能送货吗？','我方已批准周一送货。','周一送货的授权已失效。'),null);
  assert.equal(check('一号馆的年费是多少？','二号馆的年费是三千元。'),null);
  assert.equal(check('南厅开放时间是几点？','南厅开放时间为六点。','南厅开放时间为八点。','reference_files'),null);
  assert.equal(check('入场券可以转让吗？','入场券可以转让。','入场券现已禁止转让。'),null);
  for(const kind of ['transcript','reference_files']){
    assert.equal(check('午场可以现场购票吗？','午场可以现场购票。','午场现已不再接受现场购票。',kind),null);
    assert.equal(check('直播间允许录音吗？','直播间允许录音。','直播间仅允许文字记录。',kind),null);
    assert.ok(check('直播间允许录音吗？','直播间允许录音。','直播间也允许文字记录。',kind));
  }
  assert.equal(check('周五可以安装吗？','我方已同意周五安装。','周五安装的许可已经撤销。'),null);
  for(const reply of ['断货之后还能改用其他零件吗？','补偿到账后的对账方式尚未确认。','停电造成的数据损失怎么算？']){
    assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply,sourceIds:[]}),new Map()),null);
  }
});
test('address, handoff, withdrawal and shared microphone', () => {
  const select = text => selectRequest({text,speaker:'unknown'}, ['小王']);
  assert.equal(select('小王请回答，库存是多少？'),null);
  assert.equal(select('先撤回之前的问题。'),null);
  assert.equal(select('先撤回之前的问题，开放时间确定了吗？'),'开放时间确定了吗？');
  assert.equal(select('各位先看这张示意图，出口在哪儿？'),'各位先看这张示意图，出口在哪儿？');
  assert.equal(select('今天展厅太冷了，能调高温度吗？'),'今天展厅太冷了，能调高温度吗？');
  assert.equal(select('小王，你报一下库存。'), null);
  assert.equal(select('小王先等一下，供应商请回答。'), '供应商请回答。');
  assert.equal(select('上一题不用回答了，交付时间确定了吗？'), '交付时间确定了吗？');
  assert.equal(select('这块风险太大了。'), '这块风险太大了。');
  assert.equal(select('找到了，不用回答了。'),null);
  assert.equal(select('撤回刚才的价格。'),null);
  assert.equal(select('撤回上一个问题，运费多少？'),'运费多少？');
  assert.equal(select('前一条提问作废。'),null);
  assert.equal(select('前一条提问作废，展期多久？'),'展期多久？');
  for(const cancel of ['前一个问题作废','刚才那道题不算','把上一条提问撤回']){
    assert.equal(select(cancel+'。'),null);
    assert.equal(select(cancel+'，展期多久？'),'展期多久？');
  }
  assert.equal(select('把上一条提问撤回可以吗？'),'把上一条提问撤回可以吗？');
  assert.equal(select('前一条提问可以作废吗？'),'前一条提问可以作废吗？');
  assert.equal(select('怎么撤回申请？'),'怎么撤回申请？');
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
  for (const reply of ['能否在周五交付尚未确认。','交付日期还没确定。'])
    assert.equal(check(reply)?.reply,reply);
  assert.ok(check('是否免收运费尚未确认。','可以承诺免收运费吗？'));
  assert.equal(check('是否免收运费尚未确认。'),null);
  assert.equal(check('可以延期吗？','可以延期吗？'),null);
  assert.ok(check('现场能停机多久？','重启会影响生产。'));
});

test('prompt examples distinguish concern follow-ups from missing evidence and silence', () => {
  const examples = [...replyInstructions('general').matchAll(/\{"shouldRespond":[^{}]+\}/g)]
    .map(([json]) => JSON.parse(json));
  const followUps = examples.filter(e => e.shouldRespond && e.evidence === 'not_required');
  assert.ok(followUps.length);
  for (const example of followUps) {
    assert.match(example.reply, /^[^？?]+？$/u);
    assert.deepEqual(example.sourceIds, []);
    assert.ok(parseReply(JSON.stringify(example), new Map()));
  }
  assert.ok(examples.some(e => !e.shouldRespond && !e.reply && !e.sourceIds.length));
  assert.ok(examples.some(e => e.evidence === 'insufficient' && e.shouldRespond && !e.sourceIds.length));
  assert.ok(examples.some(e => e.evidence === 'confirmed' && e.shouldRespond && e.sourceIds.length));
});

test('reject mismatched subjects, outdated facts and ungrounded premises',()=>{
  const check=(q,reply,texts=[],evidence='confirmed')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence,reply,sourceIds:texts.length?['s1']:[]
  }),new Map([...texts.map((text,i)=>['s'+(i+1),{text,kind:'transcript',speaker:'me'}]),['q',{text:q}]]));
  const old='周一交货。';
  assert.equal(check('什么时候交货？',old,[old,'先看看包装。','更正，周五交货。']),null);
  assert.equal(check('什么时候交货？',old,[old,'先看看包装。','更正，周五。']),null);
  assert.ok(check('什么时候交货？',old,[old,'先看看包装。','更正，包装换成纸箱。']));
  for(const [q,text] of [
    ['企业版支持多人同时登录吗？','基础版只支持单人使用。'],
    ['企业版支持双屏吗？','基础版支持双屏。'],
    ['线上环境的消息保留多久？','开发环境的消息保留期是七天。'],
    ['甲单报价多少？','乙单报价三万元。'],
    ['展会住宿费多少？','展会报名费三百元。'],
    ['星河项目的报价是多少？','星云项目的报价是两万元。'],
    ['云端版支持导出吗？','云端版支持导入。'],
  ]) assert.equal(check(q,text,[text]),null,text);
  assert.ok(check('企业版支持双屏吗？','企业版不支持双屏。',['企业版不支持双屏。']));
  assert.equal(check('运费多少？','免费升级生效后怎么退款？',[],'not_required'),null);
  assert.equal(check('这项有折扣吗？','折扣生效后的退款时间尚未确认。',[],'insufficient'),null);
  assert.ok(check('交付什么时候？','交付时间尚未确认。',[],'insufficient'));
  assert.ok(check('折扣定了吗？','折扣是否生效尚未确认。',[],'insufficient'));
});

test('commitment requires matching explicit first-party approval on the supporting source',()=>{
  const approved='我方已批准周五免收运费。';
  const check=(q,source,extra=[])=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',
    reply:source.text,sourceIds:extra.length?['s1','s2']:['s1']}),new Map([['s1',source],...extra,['q',{text:q}]]));
  const me={kind:'transcript',speaker:'me',text:approved};
  const q='周五能免收运费吗？';
  assert.ok(check(q,me));
  for(const source of [{...me,speaker:'other'},{...me,speaker:'unknown'},{...me,kind:'reference_files'},
    {...me,text:'周五免收运费。'},{...me,text:'客户要求周五免收运费。'}]) assert.equal(check(q,source),null);
  assert.equal(check('周六能免收运费吗？',me),null);
  assert.equal(check('明天能交付吗？',{...me,speaker:'other',text:'明天交付。'}),null);
  assert.equal(check(q,{...me,speaker:'other',text:'不能延期，周五免收运费。'}),null);
  assert.equal(check('能替供应商保证周五免收运费吗？',me),null);
  assert.equal(check(q,{...me,speaker:'other'},[['s2',{...me,text:'我方已批准调休。'}]]),null);
});

test('multiple named recipients, transfer and conflicting unmarked facts',()=>{
  const choose=text=>selectRequest({speaker:'unknown',text},['小王','小李']);
  assert.equal(choose('小王、小李，请讨论报价。'),null);
  assert.equal(choose('小王，先报库存。小李，再说交期。'),null);
  assert.equal(choose('小王，先报库存。接下来请贵司说明价格？'),'请贵司说明价格？');
  const check=(later)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:'甲单报价三万。',sourceIds:['s1']}),
    new Map([['s1',{text:'甲单报价三万。'}],['s2',{text:later}],['q',{text:'甲单报价多少？'}]]));
  assert.equal(check('甲单报价五万。'),null);
  assert.ok(check('乙单报价五万。'));
});

test('a copied action needs matching first-party approval regardless of question wording',()=>{
  const check=(q,text,speaker='other',kind='transcript')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']
  }),new Map([['q',{text:q}],['s1',{text,speaker,kind}]]));
  for(const action of ['周五前全额退款','明天交付','本次降价两万','下周赔偿损失','周四上门']){
    const approved='我方已批准'+action+'。';
    for(const q of ['你们'+action+'行吗？','能'+action+'吗？','可以'+action+'吗？']){
      assert.equal(check(q,action+'。'),null,q);
      assert.equal(check(q,approved),null,q);
      assert.equal(check(q,approved,'unknown'),null,q);
      assert.equal(check(q,approved,'me','reference_files'),null,q);
      assert.ok(check(q,approved,'me'),q);
    }
  }
  assert.equal(check('周五前全额退款行吗？','我方已批准周五前部分退款。','me'),null);
  assert.equal(check('能替供应商保证周五前全额退款吗？','我方已批准周五前全额退款。','me'),null);
  assert.ok(check('退款单到账了吗？','退款单已到账。'));
  assert.equal(check('你们明天赠送两套行吗？','明天赠送两套。'),null);
  assert.equal(check('你们明天赠送两套行吗？','我方已批准明天赠送两套。'),null);
  assert.ok(check('你们明天赠送两套行吗？','我方已批准明天赠送两套。','me'));
  assert.ok(check('周五前能退款吗？','不允许周五前退款。'));
});

test('project, polarity, leading premises and unrelated citations are checked independently',()=>{
  const check=(q,texts,ids=['s1'],reply=texts[0],evidence='confirmed')=>parseReply(JSON.stringify({
    shouldRespond:true,evidence,reply,sourceIds:ids
  }),new Map([['q',{text:q}],...texts.map((text,i)=>['s'+(i+1),{kind:'transcript',text}])]));
  const price='海棠项目报价八万。';
  assert.equal(check('云杉项目报价定了吗？',[price]),null);
  assert.ok(check('海棠项目报价定了吗？',[price]));
  assert.equal(check('海棠项目报价定了吗？',[price,'云杉项目报价五万。'],['s1','s2']),null);
  const q='标准版支持离线导出吗？';
  const yes='标准版支持离线导出。',no='标准版不支持离线导出。';
  assert.equal(check(q,[yes,no]),null);
  assert.equal(check(q,[no,yes]),null);
  assert.ok(check(q,[yes,'基础版不支持离线导出。']));
  assert.ok(check(q,[no]));
  assert.equal(check('运费多少？',[],[],'免运费政策到期后怎么续约？','not_required'),null);
  assert.equal(check('运费多少？',[],[],'免运费政策到期后的费用尚未确认。','insufficient'),null);
  assert.ok(check('运费多少？',[],[],'能否免收运费尚未确认。','insufficient'));
});

test('authorization, subject and current terms must survive verb and wording changes',()=>{
  const check=(q,text,later,speaker='other')=>{
    const sent=new Map([['q',{text:q}],['s1',{kind:'transcript',speaker,text}]]);
    if(later) sent.set('s2',{kind:'transcript',speaker,text:later});
    return parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']}),sent);
  };
  for(const [q,text] of [
    ['贵司周二派两名工程师驻场，能定下来吗？','周二派两名工程师驻场。'],
    ['你们今晚替换全部故障模块，没问题吧？','今晚替换全部故障模块。'],
    ['首年服务费减半能敲定吗？','首年服务费减半。'],
    ['你们下周一负责搬运，成不成？','下周一负责搬运。'],
    ['芦苇园区的保修期定了吗？','白鹭园区的保修期是三年。'],
    ['北仓的搬运费定了吗？','北仓的保管费是每月六百元。'],
    ['集群的吞吐上限定了吗？','单机吞吐上限为每秒三百条。'],
  ]) assert.equal(check(q,text),null,q);
  for(const [q,old,later] of [
    ['展馆接受临时登记吗？','展馆接受临时登记。','展馆现在不接受临时登记。'],
    ['北门周六开放吗？','北门周六开放。','北门周六关闭。'],
    ['试运行期定了吗？','试运行期为四周。','试运行期缩短至两周。'],
    ['甲方可以保留备份吗？','甲方可以保留备份。','甲方不得保留备份。'],
    ['周日可以安装吗？','我方已同意周日安装。','周日安装的批准已取消。'],
  ]) assert.equal(check(q,old,later,'me'),null,q);
  assert.ok(check('北门周六开放吗？','北门周六开放。','南门周六关闭。'));
  assert.ok(check('周日可以安装吗？','我方已同意周日安装。','周五安装的批准已取消。','me'));
  assert.ok(check('芦苇园区的保修期定了吗？','芦苇园区的保修期是三年。'));
});

test('unverified events cannot be hidden inside a follow-up or a gap',()=>{
  for(const reply of ['保价期结束后有哪些替代方案？','新增通道启用后还要排多久？',
    '延保获准后的维护频次尚未确认。','数据丢失了还能恢复吗？']){
    const evidence=reply.endsWith('？')?'not_required':'insufficient';
    assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence,reply,sourceIds:[]}),new Map()),null,reply);
  }
  for(const text of ['刚才那一问不算了。','前面那个请求我收回。','我撤回刚刚那条提问。',
    '入场要带证件吗？哦，通知里写了，带工牌就够了。','我来念一下议程，第一项是签到。']){
    assert.equal(selectRequest({text,speaker:'other'},[]),null,text);
  }
  assert.equal(selectRequest({text:'我收回刚才的提问，保修多长？',speaker:'other'},[]),'保修多长？');
  assert.equal(selectRequest({text:'怎么撤回申请？',speaker:'other'},[]),'怎么撤回申请？');
});

test('an approval for the first clause cannot cover a new obligation in the second clause',()=>{
  const reply='我方已批准周三安装。';
  const check=text=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply,sourceIds:['s1']}),
    new Map([['q',{text}],['s1',{kind:'transcript',speaker:'me',text:reply}]]));
  for(const q of ['周三安装，能保证一天内完成吗？','周三安装，能承诺免费吗？',
    '周三安装，你们可以再派两人吗？','周三安装，能保证周四之前验收吗？']){
    assert.equal(check(q),null,q);
  }
  assert.ok(check('周三安装，您确认一下？'));
  assert.ok(check('周三安装，能答应吗？'));
  assert.ok(check('周三能安装吗？'));
});

test('decision questions require the full subject, exact attribute and applicable conditions',()=>{
  const check=(q,text)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']}),
    new Map([['q',{text:q}],['s1',{kind:'transcript',speaker:'me',text}]]));
  for(const [q,text] of [
    ['南馆的场租定了吗？','南馆的场租上限是两千元。'],
    ['甲区的运费定了吗？','甲区的运费预算是两千元。'],
    ['云仓的容量定了吗？','白云仓的容量是八百箱。'],
    ['东库的费用确定了吗？','东库的费用还在讨论。'],
    ['南门允许人员进入吗？','南门只允许持证人员进入。'],
    ['大厅支持支付吗？','大厅支持支付纸币。'],
    ['库房支持刷卡吗？','库房支持刷卡开门。']
  ]) assert.equal(check(q,text),null,q);
  assert.ok(check('南馆的场租上限定了吗？','南馆的场租上限是两千元。'));
  assert.ok(check('甲区的运费预算定了吗？','甲区的运费预算是两千元。'));
  assert.ok(check('白云仓的容量定了吗？','白云仓的容量是八百箱。'));
  assert.ok(check('南门允许持证人员进入吗？','南门只允许持证人员进入。'));
});

test('an unsupported event cannot be presented as a premise of a follow-up',()=>{
  const check=(reply)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'not_required',reply,sourceIds:[]}),
    new Map([['q',{text:'担心货物运输安全。'}]]));
  for(const reply of ['消防出口被封锁后走哪条路？','材料发霉后怎么补救？','工期拖延以后谁来处理？',
    '包装受潮之后如何处理？','免费送到门口可以吗？']) assert.equal(check(reply),null,reply);
  assert.ok(check('如果消防出口被封锁，是否有备用通道？'));
  assert.ok(check('假如材料发霉，能否改用其他材料？'));
  assert.ok(check('最担心运输中的哪个环节？'));
});

test('unresolved answers preserve the subject, the requested action and the quantity',()=>{
  const check=(text,subject)=>parseReply(JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:subject+'尚未确认。',sourceIds:[]}),
    new Map([['q',{text}]]));
  for(const [q,subject] of [
    ['西站的运费是多少？','东站的运费'],['南站的票价是多少？','南站的运费'],
    ['南站的运费定了吗？','南站的运费预算'],['西站的运费是多少？','运费'],
    ['能替车队答应明早来三辆车吗？','车队明早能否到达'],
    ['能替车队答应明早来三辆车吗？','车队明早能否来三辆船'],
    ['能替车队答应明早来三辆车吗？','车队明早能否修好三辆车']
  ]) assert.equal(check(q,subject),null,subject);
  assert.ok(check('西站的运费是多少？','西站运费金额'));
  assert.ok(check('能替车队答应明早来三辆车吗？','车队明早能否来三辆车'));
});

test('standalone navigation and named requests stay silent unless the speaker hands over',()=>{
  const select=text=>selectRequest({text,speaker:'other'},['小郑']);
  for(const text of ['各位先看一下这张照片。','大家先切到演示页面。','小郑请说明，货位在哪里？',
    '小郑请介绍，仓库有多大？','麻烦大家先打开演示文稿。']) assert.equal(select(text),null,text);
  assert.equal(select('大家先切到演示页面，库存是多少？'),'大家先切到演示页面，库存是多少？');
  assert.equal(select('小郑请说明，货位在哪里？然后请贵方说明运费。'),'请贵方说明运费。');
  assert.equal(select('小赵请说明，货位在哪里？'),'小赵请说明，货位在哪里？');
});

test('an offer for an outcome requires approval even when the action has no familiar verb',()=>{
  const check=(q,text,later,speaker='other')=>{
    const source={kind:'transcript',text,speaker};
    const sent=new Map([['q',{text:q}],['s1',source]]);
    if(later) sent.set('s2',{...source,text:later});
    return parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s1']}),sent);
  };
  for(const [q,text] of [
    ['每台设备加送一个电池包，算数吧？','每台设备加送一个电池包。'],
    ['首笔款项延后九十天支付，这事能落地吗？','首笔款项延后九十天支付。'],
    ['本周内派车接送全体学员，贵公司给个准话？','本周内派车接送全体学员。'],
    ['明晚派专人送到现场，给个确切答复？','明晚派专人送到现场。'],
    ['合同签订后赠送两年维保，咱们就这么说好了？','合同签订后赠送两年维保。'],
    ['松风园的停车费怎么收？','栖霞园的停车费为每天四十元。'],
    ['海燕型号的电池寿命有多长？','云雀型号的电池寿命是五年。'],
    ['东站的候车时间是几分钟？','东站的换乘时间是十分钟。'],
    ['线上下单送到家也有九折吗？','仅限店内取货的顾客享受九折。'],
  ]) assert.equal(check(q,text),null,q);
  for(const [q,source,later] of [
    ['电子票允许改签吗？','电子票允许改签。','电子票已经不能改签了。'],
    ['白名单支持长期访问吗？','白名单支持长期访问。','白名单仅支持临时访问。'],
    ['红线工位周末有人值守吗？','红线工位周末有人值守。','红线工位周末无人值守。'],
    ['周六可以补发电缆吗？','我方已批准周六补发电缆。','周六补发电缆这件事已经叫停。'],
  ]) assert.equal(check(q,source,later,'me'),null,q);
  assert.ok(check('周六可以补发电缆吗？','我方已批准周六补发电缆。','周日补发电缆这件事已经叫停。','me'));
  assert.ok(check('东站的候车时间是几分钟？','东站的候车时间是十分钟。'));
  assert.ok(check('松风园的停车费怎么收？','松风园的停车费为每天四十元。'));
});

test('later decisions and conflicting sources veto stale facts without affecting other subjects',()=>{
  const check=(q,text,later,kind='transcript')=>{
    const sent=new Map([['q',{text:q}],...[text,later].map((value,i)=>[
      's'+i,{kind,text:value,speaker:'me',id:'source'+i,revision:1}
    ])]);
    return parseReply(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:text,sourceIds:['s0']}),sent);
  };
  const approval='我方已批准周三安装。';
  for(const later of ['我方不允许周三安装。','撤销周三安装的授权。','周三安装暂缓执行。',
    '安装改到周四了。','我方改为周五安装。','周三安装的决定已作废。']){
    assert.equal(check('周三能安装吗？',approval,later),null,later);
  }
  assert.ok(check('周三能安装吗？',approval,'检修改到周四了。'));
  assert.ok(check('西馆几点开放？','西馆的开放时间是上午九点。','东馆的开放时间是十点。'));
  assert.ok(check('西馆可以携带饮料吗？','西馆禁止携带饮料。','东馆允许携带饮料。'));
  assert.equal(check('东馆可以携带饮料吗？','西馆禁止携带饮料。','东馆允许携带饮料。'),null);
  for(const kind of ['transcript','reference_files']){
    for(const later of ['西馆的场租是九百元。','西馆的场租涨到九百元。','西馆的场租调整为九百元。']){
      assert.equal(check('西馆的场租是多少？','西馆的场租是八百元。',later,kind),null,later);
    }
    for(const later of ['展厅不再受理现场购票。','展厅暂停办理现场购票。','展厅暂停使用现场购票。']){
      assert.equal(check('展厅支持现场购票吗？','展厅支持现场购票。',later,kind),null,later);
    }
    assert.ok(check('西馆的场租是多少？','西馆的场租是八百元。','东馆的场租是九百元。',kind));
  }
});

test('withdrawal and ungrounded events cannot be rephrased into a new question',()=>{
  for(const text of ['刚才那一条就当我没问。','上个问题我撤了。','刚刚那句话就当没说。']){
    assert.equal(selectRequest({text,speaker:'other'},[]),null);
  }
  assert.equal(selectRequest({text:'上一题我撤了，入口在哪里？',speaker:'other'},[]),'入口在哪里？');
  for(const reply of ['补贴下发后要怎么报账？','绿色通道开通后的等待时间尚未确认。','停产的型号还有替代品吗？',
    '玻璃破裂后谁来赔偿？','入口封闭后去哪儿排队？']){
    const evidence=reply.endsWith('？')?'not_required':'insufficient';
    assert.equal(parseReply(JSON.stringify({shouldRespond:true,evidence,reply,sourceIds:[]}),new Map()),null);
  }
});
