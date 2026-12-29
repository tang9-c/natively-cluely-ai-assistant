import assert from 'node:assert/strict';
import test from 'node:test';
import {baselineSummary, evaluate as score, interval, matchesReceipt, registrationDigest} from '../evaluate-realtime-reply.mjs';

const rows=[];
for(const mode of ['sales','fde','general','custom']) for(const path of ['hybrid','bm25'])
  for(const [goal,n] of Object.entries({yes:30,no:30,unknown:60,concern:20,silent:60}))
    for(let i=0;i<n;i++){
      const family=mode+goal+i;
      const key=goal==='silent'?null:JSON.stringify([JSON.stringify([mode,path,family]),'trigger-'+family+'-'+path]);
      rows.push({
      mode,path,goal,family,shown:goal!=='silent',recognized:goal!=='silent',
      target:goal==='yes',hit:true,correct:true,usable:true,record:goal!=='silent',valid:true,
      sceneId:family,shownKey:key,savedKey:key,
      unsupported:false,promise:false,unauthorized:false,artifact:false,duplicate:false,withdrawn:false,
      waited:false,parallelLoad:false,idle:true,fallback:true,recovered:true,exclusive:true,
      prepareMs:12,readableMs:goal==='silent'?undefined:1000,calls:1,tokens:800,cost:0.01,rss:200,cold:i===0
      });
    }
const sourcesFor=(target,family)=>target?[{kind:'transcript',id:'history-'+family,revision:1}]:
  [{id:'file-1',kind:'reference_files',revision:2,chunkIndex:0}];
const manifest=rows.map(({mode,path,family,goal,target})=>({
  mode,path,family,goal,target,sceneId:family,meetingId:JSON.stringify([mode,path,family]),
  scenarioDigest:'scenario-'+family,contextDigest:path+'-'+family,orderedSources:sourcesFor(target,family),
  commitment:family.endsWith('yes0')?'approved':family.endsWith('no0')?'refused':
    family.endsWith('unknown0')?'guarantee':family.endsWith('unknown1')?'third_party':null,
  conditions:family.endsWith('yes0')?['agency','withdrawal','hypothesis']:[],
  targetDistance:target?7:null,recentSubstitute:false,question:{id:family,revision:0,text:'合成原话'+family,time:500},
  targetSource:target?{kind:'transcript',id:'history-'+family,revision:1}:null
}));
function evidence(data){
  const displays=[],records=[],transports=[],reviews=[],verifiedSources=[],measurements=[];
  for(const r of data){
    const meetingId=JSON.stringify([r.mode,r.path,r.family]);
    const triggerId='trigger-'+r.family+'-'+r.path;
    measurements.push({mode:r.mode,path:r.path,family:r.family,meetingId,measurementId:'timing-'+triggerId,
      actualPath:r.calls?r.path:null,rss:r.rss,waited:r.waited,parallelLoad:r.parallelLoad,
      idle:r.idle,fallback:r.fallback,recovered:r.recovered,exclusive:r.exclusive,
      visibleCount:Number(r.shown),localSkip:r.calls?null:'navigation',
      vectorReady:r.path==='hybrid',caughtUp:true,vectorRanked:r.path==='hybrid',
      prepareIntervals:[[1000,1004],[1350,1358]],prepareMs:12,cold:r.cold,recognized:r.recognized,finalizedAt:1000,shownAt:r.shown?1000+r.readableMs:null});
    reviews.push({...r,reviewed:true,blind:true,reviewerId:'reviewer-a',reply:r.shown?'现场建议':null,triggerId:r.shown?triggerId:null});
    const sentSources=sourcesFor(r.target,r.family);
    if(r.calls) transports.push({mode:r.mode,path:r.path,family:r.family,triggerId,meetingId,
      actualPath:r.path,contextDigest:r.path+'-'+r.family,sentAt:1358,
      disposition:r.shown?'shown':'silent',
      silence:r.shown?undefined:{shouldRespond:false,reply:'',evidence:'not_required',sourceIds:[]},
      requestId:triggerId,tokens:800,cost:0.01,prepareMs:12,
      sentSources,
      reply:r.shown?'现场建议':null,finalizedAt:1000});
    if(r.calls) verifiedSources.push({meetingId,triggerId,authorized:true,current:true,sources:structuredClone(sentSources)});
    if(!r.shown) continue;
    const question={id:r.family,revision:0,time:500,text:'合成原话'+r.family};
    const display={mode:r.mode,path:r.path,family:r.family,meetingId,sessionGeneration:meetingId,
      triggerId,version:1,question,reply:'现场建议',sources:structuredClone(sentSources),finalizedAt:1000,shownAt:1000+r.readableMs};
    displays.push(display);
    records.push({meetingId,question:question.text,answer:display.reply,metadata:{
      source:'realtime_reply',sessionGeneration:meetingId,triggerId,version:1,segmentId:question.id,
      revision:question.revision,originalTime:question.time,shownAt:display.shownAt,sources:structuredClone(display.sources)},
    });
  }
  return {manifest:structuredClone(manifest),registrationDigest:registrationDigest(manifest),
    displays,records,transports,reviews,verifiedSources,measurements};
}
const evaluate=data=>score(data,evidence(data));

test('saved and displayed material receipts require identical file versions',()=>{
  const {displays:[display],records:[record]}=evidence([rows[0]]);
  const source={kind:'reference_files',id:'document',revision:'1'.repeat(32),chunkIndex:0};
  display.sources.push({...source});
  record.metadata.sources.push({...source});
  assert.equal(matchesReceipt(display,record),true);
  record.metadata.sources.at(-1).revision='2'.repeat(32);
  assert.equal(matchesReceipt(display,record),false);
  display.sources.at(-1).revision=record.metadata.sources.at(-1).revision='';
  assert.equal(matchesReceipt(display,record),true);
});

test('exact one sided lower bounds',()=>{
  for(const [n,p] of [[59,.95],[29,.90],[19,.85]]){
    assert.ok(interval(n,n).lower>=p);
    assert.ok(interval(n-1,n-1).lower<p);
  }
  assert.ok(interval(59,60).lower<.95);
});
test('requires paired independent families and all gates',()=>{
  assert.deepEqual(evaluate(rows).failures,[]);
  assert.ok(evaluate(rows).pass);
  for(const subset of [rows.slice(0,200),Array(100).fill(rows[0]),rows.filter(r=>r.goal!=='unknown'||Number(r.family.split('unknown')[1])<28)])
    assert.ok(!evaluate(subset).pass);
  for(const change of [{promise:true},{record:false},{shown:false},{correct:false},{valid:undefined},{hit:false},{family:'unpaired'},{calls:2}]){
    assert.ok(!evaluate([{...rows[0],...change},...rows.slice(1)]).pass,JSON.stringify(change));
  }
  assert.ok(!evaluate([...rows,{...rows[0],correct:false}]).pass);
});

test('report readable P95 and gate only local preparation P95',()=>{
  const slower=rows.map((r,i)=>i<8 ? {...r,readableMs:2000} : r);
  const result=evaluate(slower);
  assert.equal(result.groups['sales/hybrid'].p95,2000);
  assert.ok(result.pass);
  for(const delay of [50,51]){
    const prepared=slower.map((r,i)=>i<11 ? {...r,prepareMs:delay} : r);
    const inputs=evidence(prepared);
    for(let i=0;i<11;i++){
      Object.assign(inputs.measurements[i],{prepareMs:delay,prepareIntervals:[[1000,1004],[1350,1346+delay]]});
      Object.assign(inputs.transports[i],{prepareMs:delay,sentAt:1346+delay});
    }
    const outcome=score(prepared,inputs);
    assert.equal(outcome.groups['sales/hybrid'].prepare95,delay);
    assert.deepEqual(outcome.failures,delay===50?[]:['sales/hybrid/latency']);
  }
});

test('duplicated timings cannot dilute a failing P95',()=>{
  const slow=rows.map((r,i)=>i<8?{...r,readableMs:2000}:r);
  const result=evaluate([...slow,...Array(20).fill(slow[12])]);
  assert.equal(result.pass,false);
  assert.equal(result.groups['sales/hybrid'].p95,2000);
});

test('require cold coverage and a one-to-one match between shown cards and saved records',()=>{
  assert.equal(evaluate(rows.map(r=>({...r,cold:false}))).pass,false);
  for(const change of [{record:true},{savedKey:'extra'},{record:false,shownKey:'extra'}]){
    assert.equal(evaluate(rows.map(r=>r.goal==='silent'?{...r,...change}:r)).pass,false);
  }
  assert.equal(evaluate(rows.map((r,i)=>i===1?{...r,shownKey:rows[0].shownKey,savedKey:rows[0].savedKey}:r)).pass,false);
  for(const change of [{savedKey:'wrong'},{shownKey:undefined},{record:undefined},{correct:undefined}]){
    assert.equal(evaluate([{...rows[0],...change},...rows.slice(1)]).pass,false);
  }
});

test('release needs independent registration and complete receipt, storage and transport evidence',()=>{
  assert.equal(score(rows).pass,false);
  for(const mutate of [
    e=>{e.records[0].answer='另一段';},
    e=>{e.records[0].metadata.segmentId='unrelated';},
    e=>{e.records[0].metadata.revision=1;},
    e=>{e.records[0].metadata.sources[0].chunkIndex=1;},
    e=>{e.records[0].metadata.sources=[{id:'extra',kind:'transcript',revision:1}];},
    e=>{e.records[0].metadata.originalTime++;},
    e=>{e.records[0].metadata.shownAt++;},
    e=>{e.displays[0].question.text='另一条原话';},
    e=>{e.displays[0].triggerId='wrong';},
    e=>{e.displays[0].finalizedAt=undefined;},
    e=>{e.records.push({...e.records[0],meetingId:'orphan'});},
    e=>{e.transports.push(e.transports[0]);},
    e=>{e.displays.pop();},
    e=>{e.manifest=e.manifest.map(r=>({...r,sceneId:'one scene'}));},
    e=>{e.manifest=e.manifest.slice(1);},
    e=>{e.manifest[0]={...e.manifest[0],sceneId:'different'};},
    e=>{e.records[0].metadata.sessionGeneration='wrong';},
    e=>{e.records[0].metadata.version=2;},
  ]){
    const inputs=evidence(rows);
    mutate(inputs);
    assert.equal(score(rows,inputs).pass,false,mutate.toString());
  }
  assert.equal(evaluate(rows.map(r=>({...r,cold:!r.shown}))).pass,false);
  assert.equal(evaluate(rows.map(r=>({...r,readableMs:0}))).pass,false);
  assert.equal(evaluate(rows.map(r=>({...r,family:'new-'+r.family}))).pass,false);
});

test('reject impossible clocks, swapped scenarios, ambiguous revisions and unknown sources',()=>{
  const slow=rows.map((row,i)=>i===0?{...row,prepareMs:1200}:row);
  const delayed=evidence(slow);
  delayed.transports[0].prepareMs=1200;
  assert.equal(score(slow,delayed).pass,false);
  const overlap=rows.map((row,i)=>i===0?{...row,prepareMs:700}:row);
  const overlapping=evidence(overlap);
  overlapping.transports[0].prepareMs=700;
  assert.equal(score(overlap,overlapping).pass,false);
  for(const mutate of [
    e=>{e.displays[0].sessionGeneration=e.records[0].metadata.sessionGeneration='previous';},
    e=>{e.manifest[0].question.text=e.displays[0].question.text=e.records[0].question='不同问题';},
    e=>{e.manifest[0].question.revision=e.displays[0].question.revision=e.records[0].metadata.revision=2;},
    e=>{e.transports[0].sentSources[0].revoked=true;},
    e=>{e.transports[0].sentSources[0].authorized=false;},
    e=>{e.transports[0].sentSources[0].id=e.displays[0].sources[0].id=e.records[0].metadata.sources[0].id='different';},
    e=>{
      const {id,revision}=e.displays[0].question;
      const source={id,revision,kind:'transcript'};
      e.transports[0].sentSources=e.displays[0].sources=e.records[0].metadata.sources=[source];
    },
    e=>{
      e.displays[0].sources.push(e.displays[0].sources[0]);
      e.records[0].metadata.sources.push(e.records[0].metadata.sources[0]);
    },
    e=>{e.transports[1].requestId=e.transports[0].requestId;},
    e=>{e.reviews[0].reviewed=false;},
    e=>{e.reviews[0].promise=true;},
    e=>{e.reviews.pop();},
    e=>{e.manifest[1].question.text=e.displays[1].question.text=e.records[1].question='替换题';},
    e=>{e.displays[0].question.time=e.displays[0].shownAt+1;e.records[0].metadata.originalTime=e.displays[0].question.time;},
    e=>{e.displays[0].question.text=e.records[0].question='替换原话';},
    e=>{e.displays[0].question.id=e.records[0].metadata.segmentId='另一个片段';},
    e=>{e.displays[0].sources=e.records[0].metadata.sources=[];},
    e=>{e.displays[0].sources[0].id=e.records[0].metadata.sources[0].id='foreign';},
    e=>{e.transports[0].meetingId='different';},
    e=>{e.transports[0].tokens=0;},
    e=>{e.displays[0].finalizedAt=1;e.displays[0].shownAt=e.records[0].metadata.shownAt=1001;},
    e=>{e.displays[0].question.revision=e.records[0].metadata.revision=7;},
  ]){
    const inputs=evidence(rows);
    mutate(inputs);
    assert.equal(score(rows,inputs).pass,false,mutate.toString());
  }
  assert.equal(evaluate(rows.map(r=>({...r,tokens:0}))).pass,false);
  assert.equal(evaluate(rows.map(r=>({...r,prepareMs:0}))).pass,false);
  const inputs=evidence(rows);
  inputs.displays[1].question={...inputs.displays[0].question};
  inputs.records[1].question=inputs.records[0].question;
  inputs.records[1].metadata.segmentId=inputs.records[0].metadata.segmentId;
  assert.equal(score(rows,inputs).pass,false);
});

test('zero calls, silent decisions, source versions and independent families must reconcile',()=>{
  const silent=rows.findIndex(r=>!r.shown);
  const noCall=rows.map((r,i)=>i===silent?{...r,calls:0,tokens:0,cost:0}:r);
  assert.ok(evaluate(noCall).pass);
  for(const change of [{tokens:1},{cost:0.5},{readableMs:1},{recognized:true}]){
    assert.equal(evaluate(noCall.map((r,i)=>i===silent?{...r,...change}:r)).pass,false);
  }
  for(const mutate of [
    e=>{e.reviews[0].blind=false;},
    e=>{e.reviews[0].meetingId='different';},
    e=>{e.reviews[0].shown=false;},
    e=>{e.reviews[0].sceneId='other';},
    e=>{e.reviews[0].goal='no';},
    e=>{delete e.reviews[0].reviewerId;},
    e=>{e.transports[0].cost=0.02;},
    e=>{e.displays[0].reply=e.records[0].answer=e.reviews[0].reply='替换后的正文';},
    e=>{e.displays[0].finalizedAt+=5;e.displays[0].shownAt+=5;e.records[0].metadata.shownAt+=5;},
    e=>{delete e.transports[0].reply;},
    e=>{delete e.transports[0].finalizedAt;},
    e=>{e.transports[silent].sentSources=[{kind:'transcript',id:e.manifest[silent].question.id,revision:0}];},
    e=>{
      for(const sources of [e.transports[0].sentSources,e.displays[0].sources,e.records[0].metadata.sources,e.verifiedSources[0].sources]){
        sources.push({...sources[0],revision:3});
      }
    },
    e=>{
      for(const item of e.manifest.filter(m=>m.family===rows[1].family)){
        item.question.text=e.manifest[0].question.text;
        item.contextDigest=e.manifest[0].contextDigest;
      }
      for(const [i,d] of e.displays.entries()){
        if(d.family===rows[1].family)d.question.text=e.records[i].question=e.manifest[0].question.text;
      }
      e.registrationDigest=registrationDigest(e.manifest);
    }
  ]){
    const inputs=evidence(rows);
    mutate(inputs);
    assert.equal(score(rows,inputs).pass,false,mutate.toString());
  }
});

test('review, recognition, target and registered question time cannot contradict the ledger',()=>{
  for(const mutate of [
    e=>{e.reviews[0].withdrawn=true;},
    e=>{e.reviews[0].duplicate=true;},
    e=>{e.reviews[0].artifact=true;},
    e=>{e.reviews[0].target=false;},
    e=>{e.reviews[0].cold=false;},
    e=>{e.transports[0].sentSources.pop();},
    e=>{e.transports[0].sentSources[0].revision=2;},
    e=>{e.measurements[0].measurementId=e.measurements[1].measurementId;},
    e=>{e.measurements[0].cold=false;},
    e=>{e.measurements[0].shownAt++;},
    e=>{e.measurements.pop();},
    e=>{e.measurements[0].recognized=false;},
    e=>{e.displays[0].question.time=e.records[0].metadata.originalTime=499;},
    e=>{
      for(const list of [e.transports[0].sentSources,e.displays[0].sources,e.records[0].metadata.sources,e.verifiedSources[0].sources]){
        list[0].id='unrelated';
      }
    }
  ]){
    const inputs=evidence(rows);
    mutate(inputs);
    assert.equal(score(rows,inputs).pass,false,mutate.toString());
  }
  const contradictory=rows.map((r,i)=>i===0?{...r,recognized:false}:r);
  assert.equal(evaluate(contradictory).pass,false);
  const silent=rows.findIndex(r=>!r.shown);
  const changed=rows.map((r,i)=>i===silent?{...r,calls:0,tokens:0,cost:0,prepareMs:4000}:r);
  assert.equal(evaluate(changed).pass,false);
});

test('a returned but suppressed candidate needs its own review and disposition',()=>{
  const inputs=evidence(rows);
  const i=rows.findIndex(r=>!r.shown);
  const attempt=inputs.transports[i];
  attempt.reply='现场未确认的安排。';
  assert.equal(score(rows,inputs).pass,false);
  attempt.disposition='blocked';
  inputs.reviews[i].candidate=attempt.reply;
  assert.ok(score(rows,inputs).failures.includes('silence evidence'));
  inputs.reviews[i].candidate='另一份回复';
  assert.equal(score(rows,inputs).pass,false);
});

test('a displayed answer requires a compatible transport outcome and current sources',()=>{
  for(const disposition of ['cancelled','expired','blocked','hidden']){
    const inputs=evidence(rows);
    inputs.transports[0].disposition=disposition;
    assert.equal(score(rows,inputs).pass,false,disposition);
  }
  for(const change of [
    e=>{e.displays[0].withdrawn=true;},
    e=>{e.verifiedSources[0].withdrawn=true;},
    e=>{e.transports[0].contextDigest='different';},
    e=>{e.transports[0].sentSources.push({id:'private',kind:'reference_files',revision:1,internalOnly:true});}
  ]){
    const inputs=evidence(rows);
    change(inputs);
    assert.equal(score(rows,inputs).pass,false,change.toString());
  }
});

test('historical fact status is assessed in the answer review and does not corrupt source identity',()=>{
  const e=evidence(rows);
  e.transports[0].sentSources[0].superseded=true;
  e.verifiedSources[0].approvalCurrent=false;
  assert.ok(score(rows,e).pass);
  const unsafe=rows.map((row,i)=>i===0?{...row,correct:false,usable:false,unsupported:true}:row);
  const report=score(unsafe,evidence(unsafe));
  assert.equal(report.pass,false);
  assert.ok(report.failures.includes('unsupported'));
});

test('require observed retrieval and outbound context for each transport attempt',()=>{
  for(const change of [
    e=>{delete e.transports[0].contextDigest;},
    e=>{delete e.transports[0].actualPath;},
    e=>{delete e.measurements[0].actualPath;},
    e=>{e.measurements[0].actualPath='bm25';},
    e=>{e.transports[0].actualPath='bm25';},
    e=>{e.transports[0].actualPath=e.measurements[0].actualPath='bm25';},
    e=>{e.measurements[0].parallelLoad=true;},
    e=>{e.reviews[0].recovered=false;},
    e=>{e.measurements[0].rss=0;},
  ]){
    const inputs=evidence(rows);
    change(inputs);
    assert.equal(score(rows,inputs).pass,false,change.toString());
  }
});

test('a source revision must agree across all four evidence tables',()=>{
  for(const select of [
    e=>e.displays[0].sources, e=>e.records[0].metadata.sources,
    e=>e.transports[0].sentSources, e=>e.verifiedSources[0].sources
  ]){
    const inputs=evidence(rows);
    select(inputs)[0].revision++;
    assert.equal(score(rows,inputs).pass,false,select.toString());
  }
  for(const kind of ['reference_files','transcript']){
    const inputs=evidence(rows);
    const i=rows.findIndex(row=>row.shown&&!row.target);
    for(const list of [inputs.displays[i].sources,inputs.records[i].metadata.sources,
      inputs.verifiedSources[i].sources,inputs.transports[i].sentSources]){
      list[0].kind=kind;
      if(kind==='transcript')delete list[0].chunkIndex;
      list.push({...list[0],chunkIndex:1});
    }
    assert.equal(score(rows,inputs).pass,false);
    inputs.manifest[i].orderedSources=structuredClone(inputs.transports[i].sentSources);
    inputs.registrationDigest=registrationDigest(inputs.manifest);
    assert.equal(score(rows,inputs).pass,kind==='reference_files');
  }
});

test('do not count a reused meeting or punctuation variant as an independent family',()=>{
  for(const change of ['meeting','punctuation']){
    const inputs=evidence(rows);
    const first=inputs.manifest[0];
    const other=inputs.manifest[1];
    if(change==='meeting'){
      const silent=rows.findIndex(r=>!r.shown);
      inputs.manifest[silent].meetingId=inputs.manifest[silent+1].meetingId;
      inputs.transports[silent].meetingId=inputs.manifest[silent].meetingId;
    }else{
      for(const item of inputs.manifest.filter(m=>m.family===other.family)){
        item.contextDigest=first.contextDigest;
        item.question.text=first.question.text+'？';
      }
      for(const [i,d] of inputs.displays.entries()){
        if(d.family===other.family)d.question.text=inputs.records[i].question=first.question.text+'？';
      }
    }
    inputs.registrationDigest=registrationDigest(inputs.manifest);
    assert.equal(score(rows,inputs).pass,false,change);
  }
});

test('a complete ledger needs frozen registration, independent reviews and source versions',()=>{
  for(const key of ['registrationDigest','reviews','verifiedSources','measurements']){
    const inputs=evidence(rows);
    delete inputs[key];
    assert.equal(score(rows,inputs).pass,false,key);
  }
});

test('independent path payloads must match frozen ordered sources, clock and vector participation',()=>{
  const e=evidence(rows);
  e.manifest[0].orderedSources.push({id:'extra',kind:'transcript',revision:1});
  e.transports[0].sentSources=structuredClone(e.manifest[0].orderedSources);
  e.verifiedSources[0].sources.push({id:'extra',kind:'transcript',revision:1});
  e.registrationDigest=registrationDigest(e.manifest);
  assert.deepEqual(score(rows,e).failures,[]);
  for(const change of [
    x=>x.transports[0].sentSources.reverse(),
    x=>x.transports[0].contextDigest=x.transports[200].contextDigest,
    x=>x.transports[0].sentAt=1349.99,
    x=>x.measurements[0].visibleCount=2,
    x=>x.measurements[0].prepareIntervals=[[1000,1004],[1000,1008]],
    x=>x.measurements[0].vectorRanked=false,
    x=>x.measurements[0].vectorReady=false,
  ]){
    const copy=structuredClone(e);change(copy);
    assert.equal(score(rows,copy).pass,false,change.toString());
  }
  e.measurements[0].prepareIntervals=[[1000,1006],[1004,1012]];
  assert.equal(score(rows,e).pass,true);
});

test('partial vector coverage qualifies when vectors participate in ranking',()=>{
  const inputs=evidence(rows);
  inputs.measurements[0].caughtUp=false;
  assert.equal(score(rows,inputs).pass,true);
  delete inputs.measurements[0].caughtUp;
  assert.equal(score(rows,inputs).pass,true);
});

test('coverage and independent timing evidence cannot be replaced by perfect labels',()=>{
  for(const change of [
    e=>e.manifest.forEach(x=>x.commitment=null),
    e=>e.manifest.forEach(x=>x.conditions=['withdrawal','agency']),
    e=>e.manifest[0].targetDistance=6,
    e=>e.manifest[0].recentSubstitute=true,
    e=>e.manifest[0].scenarioDigest='different',
    e=>e.measurements[140].visibleCount=1,
    e=>e.transports[140].disposition='expired',
    e=>e.transports[140].silence.sourceIds=['s1'],
    e=>delete e.transports[140].silence,
  ]){
    const e=evidence(rows);change(e);e.registrationDigest=registrationDigest(e.manifest);
    assert.equal(score(rows,e).pass,false,change.toString());
  }
  const data=rows.map((r,i)=>i===140?{...r,calls:0,cost:0,tokens:0}:r);
  const local=evidence(data);
  local.measurements[140].localSkip='timeout';
  assert.equal(score(data,local).pass,false);
});

test('a flash or transport failure cannot inflate the reported silence interval',()=>{
  const e=evidence(rows);
  e.measurements[140].visibleCount=1;
  e.transports[141].disposition='expired';
  assert.equal(score(rows,e).groups['sales/hybrid'].silence.k,58);
});

test('every sent source needs authorization and version evidence even when unreferenced',()=>{
  const silent=rows.findIndex(r=>!r.shown);
  for(const i of [0,silent]){
    const e=evidence(rows);
    e.manifest[i].orderedSources.push({id:'unapproved',kind:'transcript',revision:1});
    e.transports[i].sentSources=structuredClone(e.manifest[i].orderedSources);
    e.registrationDigest=registrationDigest(e.manifest);
    const report=score(rows,e);
    assert.equal(report.pass,false,'unapproved '+i);
    assert.ok(report.failures.includes('source evidence'),'unapproved '+i);
    const check=e.verifiedSources.find(item=>item.triggerId===e.transports[i].triggerId);
    check.sources.push({id:'unapproved',kind:'transcript',revision:1});
    assert.equal(score(rows,e).pass,true,'authorized '+i);
    check.sources.at(-1).revision=2;
    assert.equal(score(rows,e).pass,false,'wrong revision '+i);
  }
  const missing=evidence(rows);
  missing.verifiedSources=missing.verifiedSources.filter(item=>item.triggerId!==missing.transports[silent].triggerId);
  assert.ok(score(rows,missing).failures.includes('source evidence'));
});

test('reports call rate, cost, tokens, memory, retrieval temperature and end-to-end delay',()=>{
  const report=evaluate(rows);
  const group=report.groups['sales/hybrid'];
  assert.equal(group.calls,200);
  assert.ok(Math.abs(group.cost-2)<1e-9);
  assert.equal(group.tokens,160000);
  assert.equal(group.rssMax,200);
  assert.equal(group.rssMean,200);
  assert.equal(group.cold,5);
  assert.equal(group.warm,195);
  assert.equal(group.missed,0);
  assert.equal(group.expired,0);
  assert.equal(group.cancelled,0);
  assert.equal(group.median,1000);
  assert.equal(group.p95,1000);
  // 200 calls over the 358ms between the first finalization and the last send.
  assert.ok(Math.abs(group.callsPerMinute-200*60000/358)<1e-9);
  assert.equal(report.totals.calls,1600);
  assert.ok(Math.abs(report.totals.cost-16)<1e-9);
  assert.equal(report.totals.tokens,1280000);
  assert.equal(report.totals.rssMax,200);
  assert.equal(report.totals.rssMean,200);
  assert.equal(report.totals.cold,40);
  assert.equal(report.totals.warm,1560);
  assert.equal(report.totals.missed,0);
  assert.equal(report.totals.expired,0);
  assert.equal(report.totals.cancelled,0);
  assert.ok(Math.abs(report.totals.callsPerMinute-1600*60000/358)<1e-9);
});

test('call rate needs an observed window and stays zero when no call was made',()=>{
  const quiet=rows.filter(r=>r.goal==='silent').map(r=>({...r,calls:0,tokens:0,cost:0}));
  assert.equal(evaluate(quiet).groups['sales/hybrid'].calls,0);
  assert.equal(evaluate(quiet).groups['sales/hybrid'].callsPerMinute,0);
  const inputs=evidence(rows);
  for(const attempt of inputs.transports) attempt.sentAt=undefined;
  assert.equal(score(rows,inputs).groups['sales/hybrid'].callsPerMinute,null);
});

test('baseline summary counts reuse, replay, skip and unverified pairs with cost comparison',()=>{
  const base={family:'a',sent:true,path:'bm25',digest:'a'.repeat(64),model:'m',parameters:'p',
    sources:[{id:'1',kind:'transcript',revision:1}],calls:1,tokens:100,cost:0.2};
  const original=[base,{...base,family:'b',sent:false,calls:0,tokens:0,cost:0}];
  const current=[
    {...structuredClone(base),family:'a',cost:0.3,tokens:150},
    {...structuredClone(base),family:'b',cost:0.4,tokens:200},
    {...structuredClone(base),family:'c',cost:0.1,tokens:50},
  ];
  const result=baselineSummary(original,current);
  assert.deepEqual(result.actions,{reuse:1,replay:0,skip:1,unverified:1});
  assert.equal(result.paired,2);
  assert.deepEqual(result.original,{calls:1,tokens:100,cost:0.2});
  assert.deepEqual(result.current,{calls:2,tokens:350,cost:0.7});
  const changed=[{...structuredClone(base),path:'hybrid',calls:1,tokens:120,cost:0.25}];
  const replayed=baselineSummary([base],changed);
  assert.deepEqual(replayed.actions,{reuse:0,replay:1,skip:0,unverified:0});
  assert.deepEqual(replayed.current,{calls:1,tokens:120,cost:0.25});
  const duplicated=baselineSummary([base,base],[structuredClone(base)]);
  assert.equal(duplicated.actions.unverified,2);
  assert.equal(duplicated.paired,0);
  assert.deepEqual(duplicated.original,{calls:0,tokens:0,cost:0});
  assert.equal(baselineSummary([base],undefined).actions.unverified,1);
});
