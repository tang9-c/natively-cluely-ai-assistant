import test from 'node:test';
import assert from 'node:assert/strict';
import { ipcHandler } from './helpers/onboardingRuntime.mjs';
import ts from 'typescript';
import fs from 'node:fs';
import {loadReplyModule} from './helpers/realtimeReplyRuntime.mjs';

test('ack rejects foreign windows, stale meetings, hidden windows and replay', async()=>{
  let count=0,visible=true,active=false;
  const overlay={webContents:{},isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false};
  const appState={getWindowHelper:()=>({getOverlayWindow:()=>overlay}),getIsMeetingActive:()=>active,
    getIntelligenceManager:()=>({ackRealtimeReply:key=>key.sessionGeneration==='current' && count++===0})};
  const ack=ipcHandler('ack-realtime-reply',{appState});
  const event={sender:overlay.webContents};
  const key={sessionGeneration:'current',version:1,triggerId:'t'};
  assert.equal(await ack(event,key),false);
  active=true;
  assert.equal(await ack({sender:{}},key),false);
  visible=false;assert.equal(await ack(event,key),false);visible=true;
  assert.equal(await ack(event,{...key,sessionGeneration:'old'}),false);
  assert.equal(await ack(event,key),true);assert.equal(await ack(event,key),false);
});

test('actual transcript route selects exactly one automatic path, including rollback',async()=>{
  const src=fs.readFileSync('electron/IntelligenceEngine.ts','utf8');
  const ast=ts.createSourceFile('engine.ts',src,ts.ScriptTarget.Latest,true);
  const cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='IntelligenceEngine');
  const method=cls.members.find(n=>n.name?.getText(ast)==='handleTranscript').getText(ast);
  const {outputText}=ts.transpileModule('class Engine { '+method+' }',{compilerOptions:{target:ts.ScriptTarget.ES2022}});
  const Engine=new Function(outputText+';return Engine')();
  const e=new Engine();
  let r2=0,legacy=0,manual=0;
  e.session={handleTranscript:segment=>({segment}),applySpeakerVerificationOverride:s=>s};
  e.buildIntentClassificationOptions=()=>({});
  e.detectConfirmAndEmitDynamicActions=async()=>{legacy++};
  e.observeDynamicActionContinuation=()=>{};
  e.runSkillWatcher=async()=>{manual++};
  e.routeRealtimeTurn=()=>r2++;
  const seg={text:'费用谁承担？',speaker:'interviewer',final:true};
  e.speculativeTimer=null;
  e.realtimeReply={};
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,manual],[1,0,1]);
  e.realtimeReply=null;
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,manual],[1,1,2]);
});

test('preflight refuses an unrelated sender before releasing any card text',async()=>{
  const overlay={webContents:{},isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false};
  const appState={getWindowHelper:()=>({getOverlayWindow:()=>overlay}),
    getIntelligenceManager:()=>({readRealtimeReply:()=>({reply:'ok'})})};
  const read=ipcHandler('read-realtime-reply',{appState});
  const key={sessionGeneration:'a',triggerId:'x',version:1};
  assert.equal(await read({sender:{}},key),null);
  assert.equal((await read({sender:overlay.webContents},key)).reply,'ok');
});

test('only fully readable cards fit the viewport, including ancestor clipping and overflow',()=>{
  const source=fs.readFileSync('src/components/RealtimeReplyCard.tsx','utf8');
  const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}});
  const {fullyReadable}=new Function('exports','require','innerWidth','innerHeight','getComputedStyle',outputText+';return exports')({},()=>({}),600,210,()=>({visibility:'visible',opacity:'1',overflowX:'hidden',overflowY:'hidden'}));
  const card={clientWidth:120,scrollWidth:120,clientHeight:60,scrollHeight:60,
    getBoundingClientRect:()=>({left:20,right:140,top:80,bottom:140,width:120,height:60})};
  assert.equal(fullyReadable(card),true);
  assert.equal(fullyReadable({...card,scrollHeight:61}),false);
  assert.equal(fullyReadable({...card,scrollWidth:126}),false);
  assert.equal(fullyReadable({...card,getBoundingClientRect:()=>({...card.getBoundingClientRect(),bottom:211})}),false);
  assert.equal(fullyReadable({...card,parentElement:{getBoundingClientRect:()=>({...card.getBoundingClientRect(),bottom:125})}}),false);
});

function automationEngine(){
  const src=fs.readFileSync('electron/IntelligenceEngine.ts','utf8');
  const ast=ts.createSourceFile('engine.ts',src,ts.ScriptTarget.Latest,true);
  const cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='IntelligenceEngine');
  const methods=cls.members.filter(m=>['acceptDynamicAction','beginDynamicActionGeneration','claimedActions',
    'getDynamicActionById','setRealtimeReplyEnabled','beginMeetingAutomation','ackRealtimeReply'].includes(m.name?.getText(ast)));
  const {outputText}=ts.transpileModule('class Engine { '+methods.map(m=>m.getText(ast)).join('\n')+' }',{compilerOptions:{target:ts.ScriptTarget.ES2022}});
  const Engine=new Function('SettingsManager',outputText+';return Engine')({getInstance:()=>({get:()=> 'never'})});
  const e=new Engine();
  e.currentSessionId='s';e.currentDynamicActionModeId='m';e.dynamicActionGateGeneration=1;
  e.session={getSessionGeneration:()=>1,canPersistMeeting:()=>false,recordShownReply:()=>assert.fail('saved')};
  const a={id:'a',type:'reminder',modeId:'m',sessionId:'s',status:'shown'};
  e.dynamicActionEngine={getStore:()=>({getAction:id=>id==='a'?a:null}),acceptAction:()=>{a.status='accepted';return a}};
  e.recordDynamicActionUsage=()=>{};
  e.realtimeReply={stop(){},ack:()=>({})};
  return e;
}

test('R2 forbids countdown and binds a single manual claim to the currently accepted action',()=>{
  const e=automationEngine();
  assert.equal(e.acceptDynamicAction('a',{triggerSource:'auto_countdown'}),null);
  assert.equal(e.beginDynamicActionGeneration('a','reminder'),null);
  assert.ok(e.acceptDynamicAction('a',{triggerSource:'manual'}));
  assert.equal(e.beginDynamicActionGeneration('a','wrong'),null);
  const current=e.beginDynamicActionGeneration('a','reminder');
  assert.ok(current());
  assert.equal(e.beginDynamicActionGeneration('a','reminder'),null);
  e.dynamicActionGateGeneration++;
  assert.equal(current(),false);
});

test('a meeting cannot opt back in after fallback and never-persist acknowledgements stay ephemeral',()=>{
  const e=automationEngine();
  assert.equal(e.ackRealtimeReply({sessionGeneration:1},()=>false),true);
  e.beginMeetingAutomation();
  e.setRealtimeReplyEnabled(false);
  e.setRealtimeReplyEnabled(true);
  assert.equal(e.realtimeReply,undefined);
});

test('dynamic IPC rejects stale manual acceptance before preparation and again before generation',async()=>{
  let prepared=0,started=0,canStart=false;
  const manager={getSessionGeneration:()=>1,beginDynamicActionGeneration:()=>canStart?()=>false:null,reserveWhatShouldISayRequest(){},runWhatShouldISay(){started++}};
  const generate=ipcHandler('generate-what-to-say',{
    sanitizeGenerateWhatToSayOptions:x=>x,sanitizeModeEvent:x=>x,
    SettingsManager:{getInstance:()=>({get:()=>({})})},crypto:{randomBytes:()=>''},
    appState:{processingHelper:{getLLMHelper:()=>({consumeChatImageGrants(){}})},getIntelligenceManager:()=>manager,getRAGManager(){}},
    prepareWhatToSayContext:async()=>{prepared++;return {}},
  });
  const request=()=>generate({sender:{id:1}},'test',[],{source:'dynamic_action',modeEvent:{actionId:'a',actionType:'reminder'}});
  assert.equal((await request()).statusCode,'invalid-request');
  assert.equal(prepared,0);
  canStart=true;
  assert.equal((await request()).statusCode,'invalid-request');
  assert.deepEqual([prepared,started],[1,0]);
});

function modeEngine(settings,modes,replyMode){
  const ast=ts.createSourceFile('engine.ts',fs.readFileSync('electron/IntelligenceEngine.ts','utf8'),ts.ScriptTarget.Latest,true);
  const cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='IntelligenceEngine');
  const method=cls.members.find(n=>n.name?.getText(ast)==='realtimeMode').getText(ast);
  const {outputText}=ts.transpileModule('class Engine { '+method+' }',{compilerOptions:{target:ts.ScriptTarget.ES2022}});
  const Engine=new Function('SettingsManager','ModesManager','replyMode',outputText+';return Engine')(
    settings,{getInstance:()=>modes},replyMode);
  const engine=new Engine();
  engine.session={getSessionGeneration:()=>1};
  return engine;
}

test('unreadable settings cannot grant R2 transcript or reference-file access',()=>{
  let failed=true;
  const settings={getInstance:()=>({get:()=>undefined,hasLoadError:()=>failed})};
  const engine=modeEngine(settings,{},(_id,_type,_manager,canRead)=>({materials:canRead}));
  const mode=engine.realtimeMode(1);
  assert.equal(mode.allowed({kind:'transcript'}),false);
  assert.equal(mode.materials(),false);
  failed=false;
  assert.equal(mode.allowed({kind:'transcript'}),true);
});

test('grant creation, replacement, deletion and damage rebind the next question without keeping prior access',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  let file,changed;
  const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts',{
    'node:fs':{readFileSync:()=>file,watchFile:(_p,_o,fn)=>{changed=fn;},unwatchFile:(_p,fn)=>{if(fn===changed)changed=undefined;}},
  });
  const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
  for(const [key,value] of Object.entries({ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1',CUEUP_R2_ISOLATED:'1',CUEUP_R2_GRANTS_FILE:'dummy'})){
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const owner=modeEngine({getInstance:()=>({get:()=>({}),hasLoadError:()=>false})},
    {getActiveMode:()=>({id:'a',templateType:'general'})},replyMode);
  owner.currentDynamicActionModeId='a';
  const events=[],prompts=[];
  const engine=owner.realtimeReply=new RealtimeReplyEngine({...owner.realtimeMode(1),sessionGeneration:1,emit:e=>events.push(e),
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:async prompt=>{
      prompts.push(prompt);
      return JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:'待确认。',sourceIds:[]});
    }}});
  t.after(()=>engine.stop());
  const ask=async()=>{
    engine.onFinal({id:String(Date.now()),revision:1,time:Date.now(),speaker:'other',text:'交期确定了吗？'});
    t.mock.timers.tick(350);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.at(-1)?.type,'show');
    return events.at(-1).key;
  };
  let key=await ask();
  const grant=revision=>JSON.stringify([{modeId:'a',revision,role:'role-'+revision}]);
  for(const [next,role] of [[grant(1),'role-1'],[grant(2),'role-2'],[undefined,null],[grant(3),'role-3'],['{',null]]){
    file=next;
    assert.equal(typeof changed,'function');
    changed();
    assert.equal(events.at(-1).type,'retract');
    assert.equal(engine.read(key),null);
    key=await ask();
    assert.equal(prompts.at(-1).match(/role-\d+/)?.[0]??null,role);
  }
  engine.stop();
  assert.equal(changed,undefined);
});

test('production grant changes retract the shown card and next question stops using the prior file',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  for(const key of ['CUEUP_R2_GRANTS_FILE','CUEUP_R2_ISOLATED','ELECTRON_E2E','ELECTRON_E2E_SKIP_AUDIO_START']){
    const old=process.env[key];delete process.env[key];
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old;});
  }
  const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');
  const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
  const {createHash}=await import('node:crypto');
  const approved={modeId:'a',id:'f',fileName:'报价单',content:'甲单报价三万元。'};
  const sha=createHash('sha256').update(approved.content).digest('hex');
  let grant={modeId:'a',revision:1,publish:[{id:'f',sha256:sha}]};
  const listeners=new Set();
  const modes={
    getActiveMode:()=>({id:'a',templateType:'sales'}),
    getContextReferenceFiles:()=>[approved],
    getRealtimeReplyGrant:modeId=>modeId==='a'?grant:undefined,
    onContextChanged:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  };
  const settings={getInstance:()=>({get:key=>key==='providerDataScopes'?{reference_files:true}:undefined,hasLoadError:()=>false})};
  const owner=modeEngine(settings,modes,replyMode);
  owner.currentDynamicActionModeId='a';
  owner.currentDynamicActionTemplateType='sales';
  const events=[],prompts=[];
  const engine=owner.realtimeReply=new RealtimeReplyEngine({...owner.realtimeMode(1),sessionGeneration:1,emit:e=>events.push(e),
    llm:{isLocalOnly:()=>false,getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:async prompt=>{
      prompts.push(prompt);
      const authorized=prompt.includes('甲单报价三万元');
      return JSON.stringify({shouldRespond:true,evidence:authorized?'confirmed':'insufficient',
        reply:'三万元。',sourceIds:authorized?['m1']:[]});
    }}});
  t.after(()=>engine.stop());
  const ask=async()=>{
    engine.onFinal({id:String(Date.now()),revision:1,time:Date.now(),speaker:'other',text:'甲单报价多少？'});
    t.mock.timers.tick(350);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.at(-1)?.type,'show');
    return events.at(-1).key;
  };
  let key=await ask();
  assert.match(prompts.at(-1),/甲单报价三万元/);

  grant={modeId:'a',revision:2,publish:[]};
  for(const listener of listeners) listener('a');
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.read(key),null);
  key=await ask();
  assert.doesNotMatch(prompts.at(-1),/甲单报价三万元/);

  grant={modeId:'a',revision:3,publish:[{id:'f',sha256:sha}]};
  key=await ask();
  assert.match(prompts.at(-1),/甲单报价三万元/);
});

test('reference file publication IPC only forwards identifiers to the main-process manager',async()=>{
  const calls=[];
  const manager={setRealtimeReplyPublish:(modeId,fileId,enabled)=>{calls.push([modeId,fileId,enabled]);
    return {success:true,grant:{modeId,revision:1,publish:[]}};}};
  const handler=ipcHandler('modes:set-reference-file-publish',{
    require:()=>({ModesManager:{getInstance:()=>manager}}),
  });
  assert.deepEqual(await handler({},'a','f',true),{success:true,grant:{modeId:'a',revision:1,publish:[]}});
  assert.deepEqual(calls,[['a','f',true]]);
  const failing=ipcHandler('modes:set-reference-file-publish',{
    require:()=>{throw new Error('boom');},
  });
  const failed=await failing({},'a','f',false);
  assert.equal(failed.success,false);
  assert.equal(failed.error,'boom');
});
