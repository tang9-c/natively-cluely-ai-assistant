import test from 'node:test';
import assert from 'node:assert/strict';
import {loadReplyModule} from './helpers/realtimeReplyRuntime.mjs';
import ts from 'typescript';
import fs from 'node:fs';
const {SessionTracker}=loadReplyModule('electron/SessionTracker.ts',{'./llm':{}});
const {LiveRAGIndexer}=loadReplyModule('electron/rag/LiveRAGIndexer.ts');
const make=(id,text='编号'+id+'。')=>({speaker:'interviewer',segmentId:String(id),timestamp:1000+id*1000,final:true,text});
test('R2 survives rollback and keeps first 500 until reset, with no summarization',async()=>{
  const session=new SessionTracker();
  let recaps=0;
  session.setRecapLLM({generate:async()=>{recaps++;return 'old'}});
  session.retainOriginals();
  for(let i=1;i<=1801;i++)session.handleTranscript(make(i));
  session.handleTranscript({...make(250,'已经订正。'),editRevision:1});
  await Promise.resolve();
  assert.equal(recaps,0);assert.equal(session.getFullTranscript().length,1801);
  assert.equal(session.getFullTranscript()[249].text,'已经订正。');
  session.reset();assert.equal(session.getFullTranscript().length,0);
});
test('no text-only dedupe across shared microphone and no arrival-order rewrites',()=>{
  const tracker=new SessionTracker();
  const a=make(1,'知道了。');
  tracker.handleTranscript({...a,speakerId:'1'});
  tracker.handleTranscript({...a,speakerId:'2',segmentId:'x',timestamp:2100});
  assert.equal(tracker.getFullTranscript().length,2);
  const early=tracker.handleTranscript({...make(0,'更早。'),timestamp:100});
  assert.equal(early.historical,true);
  assert.deepEqual(tracker.getFullTranscript().map(x=>x.segmentId),['0','1','x']);
});
test('forbidden retention stays forbidden even if a later setting enables saving',()=>{
  for(const [retention,meta] of [['never',{}],['forever',{doNotPersist:true}],['bad',{}]]) {
    const s=new SessionTracker();
    s.setMeetingMetadata(meta);
    assert.equal(s.canPersistMeeting(retention),false);
    assert.equal(s.canPersistMeeting('forever'),false);
    s.reset();assert.equal(s.canPersistMeeting('forever'),true);
  }
});
test('live revocation discards unflushed tail, refuses delayed embedding and permits next meeting',async t=>{
  const task=Promise.withResolvers();let writes=0,embeds=0;
  const index=new LiveRAGIndexer({saveChunks:()=>{writes++;return [1]},storeEmbedding:()=>{embeds++;}},
    {isReady:()=>true,getActiveSpaceKey:()=>'fixture:1',getEmbedding:()=>task.promise});
  t.after(()=>index.dispose());
  await index.start('first');
  index.feedSegments([make(1,'原始审批已经完成，可以安排后续的到货验收时间。')]);
  const processing=index.tick(true);
  assert.equal(writes,1);
  index.feedSegments([make(2,'这条待处理尾帧不得写入持久化存储。')]);
  index.discard();
  task.resolve([1]);await processing;
  assert.equal(embeds,0);assert.equal(writes,1);assert.equal(index.isRunning(),false);
  await index.start('next');assert.equal(index.isRunning(),true);
  await index.stop();assert.equal(writes,1);
});
test('stop freezes both inference paths while draining tail finals into the session',()=>{
  const f=ts.createSourceFile('engine.ts',fs.readFileSync('electron/IntelligenceEngine.ts','utf8'),ts.ScriptTarget.Latest,true);
  const members=f.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='IntelligenceEngine').members;
  const body=members.filter(n=>['freezeMeetingAutomation','handleTranscript'].includes(n.name?.getText(f))).map(n=>n.getText(f)).join('\n');
  const Engine=new Function(ts.transpileModule('class Engine {'+body+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return Engine')();
  let drained=0,stopped=0;const controller=new AbortController();
  const e=Object.assign(new Engine(),{activeWhatToSayAbortController:controller,session:{retainOriginals(){},handleTranscript:x=>{drained++;return {segment:x}}},
    setRealtimeReplyEnabled(value){assert.equal(value,false);stopped++},clearDynamicActionContext(){stopped++},clearSpeculativeAnswerState(){},speculativeTimer:null});
  e.freezeMeetingAutomation();e.handleTranscript(make(1));
  assert.deepEqual([stopped,drained],[2,1]);assert.ok(controller.signal.aborted);
});

test('real transcript route skips all history scans on append and suppresses live indexing during drain',()=>{
  const file=ts.createSourceFile('main.ts',fs.readFileSync('electron/main.ts','utf8'),ts.ScriptTarget.Latest,true);
  const route=file.statements.filter(ts.isClassDeclaration).flatMap(n=>[...n.members])
    .find(n=>n.name?.getText(file)==='routeTranscriptPayload');
  const Main=new Function(ts.transpileModule('class Main {'+route.getText(file)+'}',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return Main')();
  const calls=[];
  const main=Object.assign(new Main(),{isMeetingActive:true,liveRetention:true,recordOnboardingMeetingEvent(){},
    logMeetingEchoDiagnostics(){},transcriptIpcBatcher:{enqueue(){}},
    intelligenceManager:{getSessionGeneration:()=> 's',matchesPreview:()=>false,canPersistMeeting:()=>true,handleTranscript:segment=>{
      calls.push('append');return {segment};
    }},
    ragManager:{feedLiveTranscript(){calls.push('index')}}});
  main.routeTranscriptPayload({...make(1),speaker:'user'});
  main.isMeetingActive=false;main._isDraining=true;
  main.routeTranscriptPayload({...make(2),speaker:'user'});
  assert.deepEqual(calls,['append','index','append']);
});

test('corrupt settings lock out live and durable writes while a true first run keeps defaults',()=>{
  for (const payload of [null,'{','[]','{"meetingRetention":"never"}']) {
    const {SettingsManager}=loadReplyModule('electron/services/SettingsManager.ts',{
      electron:{app:{isReady:()=>true,getPath:()=>'/fixture'}},
      fs:{existsSync:()=>payload!==null,readFileSync:()=>payload},
    });
    const settings=SettingsManager.getInstance();
    const session=new SessionTracker();
    assert.equal(session.canPersistMeeting(settings.getMeetingRetentionForWrite()),payload===null);
    assert.equal(session.canPersistMeeting('forever'),payload===null);
  }
});

test('overlay reset preserves the current meeting and never clears a latched prohibition',async()=>{
  const {ipcHandler}=await import('./helpers/onboardingRuntime.mjs');
  const tracker=new SessionTracker();
  tracker.setMeetingMetadata({doNotPersist:true});
  tracker.handleTranscript(make(1));
  const generation=tracker.getSessionGeneration();
  let cleared=false;
  const manager={reset:()=>tracker.reset(),clearSessionContext:()=>tracker.clearSessionContext(),resetEngine:()=>{cleared=true}};
  const reset=ipcHandler('reset-intelligence',{appState:{getIntelligenceManager:()=>manager}});
  assert.ok((await reset()).success);
  assert.equal(tracker.canPersistMeeting('forever'),false);
  assert.equal(tracker.getSessionGeneration(),generation);
  assert.equal(tracker.getFullTranscript().length,1);
  assert.equal(cleared,true);
});
