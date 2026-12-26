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
  const changed=tracker.handleTranscript({...next,editRevision:1,text:'安排在周四。'});
  assert.equal(changed.segment.segmentId,'first');
  assert.equal(changed.segment.text,'本次培训安排在周四。');
  assert.equal(changed.segment.editRevision,2);
  assert.equal(tracker.handleTranscript({...next,editRevision:1}),null);
  assert.equal(tracker.handleTranscript({...origin,editRevision:1,text:'本次演练'}).segment.text,'本次演练安排在周四。');
  assert.deepEqual(tracker.getFullTranscript().filter(s=>s.segmentId==='first').map(s=>s.editRevision),[3]);
  assert.ok(tracker.setSpeakerVerificationOverride({segmentId:'second',action:'force_me',sessionGeneration:tracker.getSessionGeneration()}));
  assert.equal(tracker.getFullTranscript().find(s=>s.segmentId==='first').editRevision,4);
});

test('an edit during asynchronous compaction survives the summary completion',async()=>{
  const tracker=new SessionTracker();
  let finish;
  tracker.setRecapLLM({generate:()=>new Promise(resolve=>{finish=resolve;})});
  const first={speaker:'interviewer',segmentId:'a',timestamp:1000,final:true,text:'展厅的'};
  const second={...first,segmentId:'b',timestamp:1200,text:'租期多长？'};
  tracker.handleTranscript({...first});
  tracker.handleTranscript({...second});
  for(let i=0;i<1800;i++) tracker.handleTranscript({...first,segmentId:'n'+i,timestamp:10000+i*4000,text:'编号'+i});
  tracker.handleTranscript({...second,editRevision:1,text:'面积多大？'});
  finish('合成摘要');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(tracker.getFullTranscript().find(s=>s.segmentId==='a').text,'展厅的面积多大？');
  assert.equal(tracker.handleTranscript({...first,editRevision:1,text:'北厅的'}).segment.text,'北厅的面积多大？');
});

test('a duplicate of a merged question accepts whole revisions and preserves later fragment edits',()=>{
  const tracker=new SessionTracker();
  const start=Date.now();
  const send=(segmentId,text,offset,editRevision=0)=>tracker.handleTranscript({
    speaker:'interviewer',segmentId,text,timestamp:start+offset,editRevision,final:true,
    rawSegmentIds:segmentId==='copy'?['a','b']:segmentId==='dup'?['x','y']:undefined
  });
  send('a','项目的',0);
  send('b','价格是多少？',120);
  assert.equal(send('copy','项目的价格是多少？',180),null);
  const corrected=send('copy','项目的费用是多少？',180,1).segment;
  assert.equal(corrected.segmentId,'a');
  assert.equal(corrected.timestamp,start);
  assert.equal(corrected.editRevision,2);
  assert.deepEqual(corrected.rawSegmentIds,['a','b','copy']);
  assert.equal(send('copy','项目的价格是多少？',180,0),null);
  assert.equal(send('a','展位的',0,1).segment.text,'展位的费用是多少？');
  assert.equal(tracker.getFullTranscript().length,1);
  assert.equal(tracker.getContext().at(-1).text,'展位的费用是多少？');
});

test('an opaque whole-copy edit cannot resurrect old fragments on replay',()=>{
  const tracker=new SessionTracker();
  const start=Date.now();
  const send=(segmentId,text,offset,editRevision=0)=>tracker.handleTranscript({
    speaker:'interviewer',segmentId,text,timestamp:start+offset,editRevision,final:true,
    rawSegmentIds:segmentId==='copy'?['a','b']:segmentId==='dup'?['x','y']:undefined
  });
  send('x','车辆',0);
  send('y','在哪儿停？',90);
  send('dup','车辆在哪儿停？',110);
  assert.equal(send('dup','进口要排多久？',110,1).segment.text,'进口要排多久？');
  assert.equal(send('y','在哪儿停？',90),null);
  assert.equal(send('dup','东进口要排多久？',110,2).segment.text,'东进口要排多久？');
  assert.deepEqual(tracker.getFullTranscript().map(s=>s.text),['东进口要排多久？']);
});

test('internal text cannot replace or reintroduce a visible transcript in any history view',()=>{
  const tracker=new SessionTracker();
  const base={speaker:'interviewer',segmentId:'a',timestamp:Date.now(),final:true,text:'项目的'};
  tracker.handleTranscript({...base});
  tracker.handleTranscript({...base,segmentId:'b',text:'交期是什么时候？',timestamp:base.timestamp+100});
  tracker.handleTranscript({...base,segmentId:'dup',rawSegmentIds:['a','b'],text:'项目的交期是什么时候？',timestamp:base.timestamp+120});
  assert.equal(tracker.handleTranscript({...base,segmentId:'b',editRevision:1,text:'CONTEXT: internal only'}),null);
  assert.equal(tracker.handleTranscript({...base,segmentId:'b',editRevision:0,text:'交期是什么时候？'}),null);
  assert.equal(tracker.handleTranscript({...base,segmentId:'new',text:'You are a helper for internal use'}),null);
  assert.deepEqual(tracker.getFullTranscript(),[]);
  assert.deepEqual(tracker.getContext(),[]);
  assert.equal(tracker.getFullSessionContext(),'');
  assert.equal(tracker.getLastInterviewerTurn(),null);
});

test('merged questions get distinct revisions and edits to their aliases replace only that part',()=>{
  const tracker=new SessionTracker();
  const start=Date.now()-5000;
  const send=(id,text,time,editRevision=0)=>tracker.handleTranscript({
    segmentId:id,text,timestamp:start+time,editRevision,final:true,speaker:'interviewer'
  });
  const first=send('a','培训名单',1000).segment;
  const second=send('b','什么时候',1200).segment;
  const third=send('c','可以公布？',1400).segment;
  assert.equal(first.editRevision,0);
  assert.equal(second.editRevision,1);
  assert.equal(third.editRevision,2);
  assert.equal(third.text,'培训名单什么时候可以公布？');
  const edited=send('b','最迟哪天',1200,1).segment;
  assert.equal(edited.segmentId,'a');
  assert.equal(edited.editRevision,3);
  assert.equal(edited.text,'培训名单最迟哪天可以公布？');
  assert.equal(send('b','什么时候',1200),null);
  assert.equal(send('b','最迟哪天',1200,1),null);
  assert.equal(tracker.getFullTranscript().length,1);
  assert.equal(tracker.getContext(60)[0].text,edited.text);
  assert.ok(tracker.setSpeakerVerificationOverride({segmentId:'b',action:'force_me',sessionGeneration:tracker.getSessionGeneration()}));
  assert.equal(tracker.getFullTranscript()[0].editRevision,4);
  assert.equal(tracker.getFullTranscript()[0].speakerIdentityCorrection.identity,'me');
  assert.equal(tracker.getFullTranscript()[0].rawSegmentIds.length,3);
  const corrected=send('a','参展名单',1000,1).segment;
  assert.equal(corrected.text,'参展名单最迟哪天可以公布？');
  assert.equal(corrected.editRevision,5);
  assert.equal(tracker.getFullTranscript().length,1);
});
