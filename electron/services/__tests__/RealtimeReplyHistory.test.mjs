import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {SessionTracker} = loadReplyModule('electron/SessionTracker.ts',{'./llm':{}});
test('501 visible short replies survive history only; reset rejects delayed ack',()=>{
  const tracker = new SessionTracker();
  const item={sessionGeneration:tracker.getSessionGeneration(),reply:'可以。',version:1,shownAt:123,
    question:{time:1,id:'a',revision:1,text:'可以吗？'},sources:[]};
  for (let i=0;i<501;i++) assert.ok(tracker.recordShownReply({...item,triggerId:String(i)}));
  assert.equal(tracker.recordShownReply({...item,triggerId:'500'}),false);
  assert.equal(tracker.getFullUsage('history').length,501);
  assert.equal(tracker.getFullUsage().length,0);
  assert.equal(tracker.getFullTranscript().length,0);
  tracker.reset();
  assert.equal(tracker.recordShownReply({...item,triggerId:'1'}),false);
  assert.equal(tracker.getFullUsage('history').length,0);
});

test('a meeting keeps one canonical transcript row per ID and retains acknowledged originals',()=>{
  const tracker=new SessionTracker();
  const original={speaker:'interviewer',segmentId:'training',timestamp:1000,editRevision:0,final:true,text:'培训安排几场？'};
  const add=segment=>tracker.handleTranscript({...segment});
  add(original);
  assert.ok(tracker.recordShownReply({sessionGeneration:tracker.getSessionGeneration(),triggerId:'first',
    version:1,reply:'场次尚未确认。',shownAt:2000,sources:[],
    question:{id:original.segmentId,text:original.text,revision:0,time:1000,speaker:'other'}}));
  add({...original,segmentId:'gap',timestamp:6000,text:'嗯。'});
  assert.equal(add(original),null);
  const changed={...original,editRevision:1,text:'培训安排几场，每场多久？'};
  assert.equal(add(changed).segment.editRevision,1);
  assert.equal(add(original),null);
  assert.equal(add(changed),null);
  assert.deepEqual(tracker.getFullTranscript().map(s=>[s.segmentId,s.editRevision,s.text]),[
    ['training',1,changed.text],['gap',0,'嗯。']]);
  assert.equal(tracker.getFullUsage('history')[0].question,original.text);
  assert.equal(tracker.getFullUsage('history')[0].metadata.revision,0);
  tracker.reset();
  assert.ok(add(original));
});

test('deduplication survives merged aliases and history compaction',async()=>{
  const tracker=new SessionTracker();
  tracker.setRecapLLM({generate:async()=> '合成摘要'});
  const origin={speaker:'user',segmentId:'first',timestamp:1000,final:true,text:'本次培训'};
  const next={...origin,timestamp:1100,segmentId:'second',text:'安排在周三。'};
  tracker.handleTranscript({...origin});
  assert.ok(tracker.handleTranscript({...next}).mergedIntoPrevious);
  for(let i=0;i<1800;i++) tracker.handleTranscript({...origin,segmentId:'s'+i,timestamp:10000+i*4000,text:'进度'+i});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(tracker.getFullTranscript().length,1301);
  assert.equal(tracker.handleTranscript({...origin}),null);
  assert.equal(tracker.handleTranscript({...next}),null);
  assert.equal(tracker.getFullTranscript().length,1301);
});
