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
  let r2=0,legacy=0,skillWatcher=0;
  e.session={handleTranscript:segment=>({segment}),applySpeakerVerificationOverride:s=>s};
  e.buildIntentClassificationOptions=()=>({});
  e.detectConfirmAndEmitDynamicActions=async()=>{legacy++};
  e.observeDynamicActionContinuation=()=>{};
  e.runSkillWatcher=async()=>{skillWatcher++};
  e.routeRealtimeTurn=()=>r2++;
  const seg={text:'费用谁承担？',speaker:'interviewer',final:true};
  e.speculativeTimer=null;
  e.realtimeReply={};
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,skillWatcher],[1,0,0]);
  e.realtimeReply=null;
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,skillWatcher],[1,1,1]);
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

test('retired Sales and FDE action requests are rejected before context preparation', async () => {
  const generate = ipcHandler('generate-what-to-say', {
    appState: {getIntelligenceManager: () => assert.fail('retired action reached the meeting workflow')},
    prepareWhatToSayContext: () => assert.fail('retired action reached context preparation'),
    redactForLog: () => [],
  });
  for (const manualActionType of ['pricing_request', 'fde_security_review']) {
    for (const question of [undefined, '合成文字问题']) {
      const result = await generate({sender: {id: 1}}, question, undefined, {
        requestId: 'what_fixture', manualActionType,
      });
      assert.equal(result.statusCode, 'invalid-request');
    }
  }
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
  const engine=modeEngine(settings,{getActiveMode:()=>({id:'a',templateType:'general'})},(_id,_type,_manager,canRead)=>({materials:canRead}));
  const mode=engine.realtimeMode(1);
  assert.equal(mode.allowed({kind:'transcript'}),false);
  assert.equal(mode.materials(),false);
  failed=false;
  assert.equal(mode.allowed({kind:'transcript'}),true);
});

test('the provider reference setting retracts a shown card and controls subsequent questions',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');
  const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
  const approved={modeId:'a',id:'f',fileName:'报价单',content:'甲单报价三万元。',contentVersion:'v1'};
  let scopes={reference_files:true};
  const listeners=new Set();
  const modes={
    getActiveMode:()=>({id:'a',templateType:'sales'}),
    getContextReferenceFiles:()=>[approved],
    getContextReferenceFileVersions:()=>[{id:approved.id,contentVersion:approved.contentVersion}],
    onContextChanged:listener=>{listeners.add(listener);return ()=>listeners.delete(listener);},
  };
  const settings={getInstance:()=>({get:key=>key==='providerDataScopes'?scopes:undefined,hasLoadError:()=>false})};
  const owner=modeEngine(settings,modes,replyMode);
  const events=[],prompts=[];
  const engine=owner.realtimeReply=new RealtimeReplyEngine({...owner.realtimeMode(1),sessionGeneration:1,emit:e=>events.push(e),
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:async prompt=>{
      prompts.push(prompt);
      const authorized=prompt.includes('甲单报价三万元');
      return JSON.stringify({shouldRespond:true,evidence:authorized?'confirmed':'insufficient',
        reply:'三万元。',sourceIds:authorized?['m1']:[]});
    }}});
  t.after(()=>engine.stop());
  const ask=async()=>{
    await new Promise(setImmediate);
    engine.onFinal({id:String(Date.now()),revision:1,time:Date.now(),speaker:'other',text:'甲单报价多少？'});
    t.mock.timers.tick(350);await new Promise(resolve=>setImmediate(resolve));
    assert.equal(events.at(-1)?.type,'show');
    return events.at(-1).key;
  };
  let key=await ask();
  assert.match(prompts.at(-1),/甲单报价三万元/);

  scopes={reference_files:false};
  engine.refreshAccess();
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.read(key),null);
  key=await ask();
  assert.doesNotMatch(prompts.at(-1),/甲单报价三万元/);

  scopes={reference_files:true};
  engine.refreshAccess();
  key=await ask();
  assert.match(prompts.at(-1),/甲单报价三万元/);
});

test('editing or denying mode context after preparation blocks the queued request without file citations', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 10000});
  let customContext = '甲项目角色';
  let allowed = true;
  const mode = replyMode('mode', 'sales', {
    getActiveMode: () => ({id: 'mode', templateType: 'sales', customContext}),
    getContextReferenceFileVersions: () => [], onContextChanged: () => () => {},
  }, () => allowed);
  const queued = [];
  const engine = new RealtimeReplyEngine({...mode, sessionGeneration: 's', allowed: () => true, emit() {},
    llm: {isLocalOnly: () => false, getCurrentModel: () => 'natively', getCurrentModelExecutionKind: () => 'cloud',
      generateContentStructured: (prompt, options) => new Promise(resolve => queued.push({prompt, options, resolve}))}});
  t.after(() => engine.stop());
  const ask = async id => {
    engine.onFinal({id, revision: 1, speaker: 'other', time: Date.now(), text: '谁负责验收？'});
    t.mock.timers.tick(350);
    await new Promise(setImmediate);
    const call = queued.at(-1);
    assert.equal(call.options.canSend(), true);
    return call;
  };
  const first = await ask('first');
  assert.match(first.prompt, /甲项目角色/);
  customContext = '乙项目角色';
  assert.equal(first.options.canSend(), false);
  first.resolve('');
  await new Promise(setImmediate);
  const second = await ask('second');
  assert.match(second.prompt, /乙项目角色/);
  allowed = false;
  assert.equal(second.options.canSend(), false);
  second.resolve('');
  await new Promise(setImmediate);
  const third = await ask('third');
  assert.deepEqual(third.options.dataScopes, ['transcript']);
  assert.doesNotMatch(third.prompt, /甲项目角色|乙项目角色/);
  third.resolve('');
});

const routing = loadReplyModule('electron/services/dynamic-actions/DynamicActionEngine.ts');
const {RealtimeReplyEngine} = loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
const {replyMode} = loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');

function matrixOwner({modes, settings, path, observed}) {
  const source = fs.readFileSync('electron/IntelligenceEngine.ts', 'utf8');
  const ast = ts.createSourceFile('engine.ts', source, ts.ScriptTarget.Latest, true);
  const cls = ast.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'IntelligenceEngine');
  const names = ['beginMeetingAutomation', 'setRealtimeReplyEnabled', 'setDynamicActionContext', 'clearDynamicActionContext', 'realtimeMode',
    'routeRealtimeTurn', 'handleTranscript', 'reset'];
  const methods = cls.members.filter(m => names.includes(m.name?.getText(ast))).map(m => m.getText(ast));
  const {outputText} = ts.transpileModule('class Owner {' + methods.join('\n') + '}', {
    compilerOptions: {target: ts.ScriptTarget.ES2022},
  });
  const vector = Array.from({length: 384}, (_, i) => Number(i === 0));
  const bindings = {
    ...routing, replyMode,
    SettingsManager: {getInstance: () => settings}, ModesManager: {getInstance: () => modes},
    SkillActivationManager: {getInstance: () => ({clearMeetingActivations() {}})},
    SkillWatcherService: {getInstance: () => ({clearSessionState() {}})},
    performance: {timeOrigin: 0, now: () => Date.now()},
    isInternalTranscriptPrompt: () => false, resolveSpeakerIdentity: () => ({identity: 'other'}),
    LocalEmbeddingProvider: class {
      name = 'local'; space = 'fixture'; symmetric = true;
      isAvailable = async () => path === 'hybrid'; isReady = () => path === 'hybrid';
      embed = async () => vector;
    },
    RealtimeReplyEngine: class extends RealtimeReplyEngine {
      constructor(deps) { super({...deps, onRetrieval: row => observed.push(row.actualPath)}); }
    },
  };
  const Owner = new Function(...Object.keys(bindings), outputText + ';return Owner')(...Object.values(bindings));
  return new Owner();
}

test('R2 starts without a mode and takes over when a mode is selected during the meeting', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 10_000});
  let active;
  let onModeChanged;
  const modes = {
    getActiveMode: () => active,
    getContextReferenceFileVersions: () => [],
    onContextChanged: listener => { onModeChanged = listener; return () => { onModeChanged = undefined; }; },
  };
  const settings = {hasLoadError: () => false, get: () => ({}), onConfigurationChanged: () => () => {}};
  const engine = matrixOwner({modes, settings, path: 'bm25', observed: []});
  const requests = [];
  Object.assign(engine, {
    session: {getSessionGeneration: () => 'meeting', retainOriginals() {},
      handleTranscript: segment => ({segment}), applySpeakerVerificationOverride: segment => segment},
    llmHelper: {isLocalOnly: () => false, getCurrentModel: () => 'natively', getCurrentModelExecutionKind: () => 'cloud',
      generateContentStructured: async (prompt, options) => {
        assert.equal(options.canSend(), true);
        requests.push(JSON.parse(prompt.split('\n').at(-1)).q);
        return '{"shouldRespond":false,"evidence":"not_required","reply":"","sourceIds":[]}';
      }},
    cancelDynamicActionGateRuns() {}, clearSpeculativeAnswerState() {},
    dynamicActionContinuationService: {cancelForContext() {}},
    runSkillWatcher: () => assert.fail('R2 must not start the skill watcher'),
    detectConfirmAndEmitDynamicActions: () => assert.fail('R2 must not start a dynamic action'),
  });
  t.after(() => engine.setRealtimeReplyEnabled(false));
  engine.beginMeetingAutomation();
  const source = fs.readFileSync('electron/main.ts', 'utf8');
  const start = source.indexOf('let _meetingTelemetrySessionId:');
  const end = source.indexOf('// Phase 6 — meeting_start telemetry', start);
  assert.ok(start >= 0 && end > start);
  const {outputText} = ts.transpileModule(source.slice(start, end), {compilerOptions: {target: ts.ScriptTarget.ES2022}});
  const startAutomation = new Function('app', 'process', 'R2_RELEASE_ENABLED', 'require', outputText);
  startAutomation.call({intelligenceManager: engine}, {isPackaged: true}, {env: {}}, true,
    () => ({ModesManager: {getInstance: () => modes}}));
  const running = engine.realtimeReply;
  assert.ok(running);

  const enter = text => engine.handleTranscript({
    speaker: 'interviewer', final: true, timestamp: Date.now(), text, segmentId: text,
  });
  const flush = async () => {
    t.mock.timers.tick(350);
    await new Promise(setImmediate);
  };
  enter('选模式前的发言');
  await flush();
  assert.deepEqual(requests, []);
  active = {id: 'general', templateType: 'general'};
  onModeChanged();
  engine.setDynamicActionContext({sessionId: 'selected', modeId: active.id, modeTemplateType: active.templateType});
  await flush();
  assert.deepEqual(requests, []);
  assert.equal(engine.realtimeReply, running);
  assert.equal(engine.dynamicActionEngine, null);
  enter('选模式后的发言');
  await flush();
  assert.deepEqual(requests, ['选模式后的发言']);
});

test('reset-intelligence retracts and cancels R2 while new turns still use R2', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 10_000});
  const mode = {id: 'general', templateType: 'general'};
  const modes = {getActiveMode: () => mode, getContextReferenceFileVersions: () => [], onContextChanged: () => () => {}};
  const settings = {hasLoadError: () => false, get: () => ({}), onConfigurationChanged: () => () => {}};
  const engine = matrixOwner({modes, settings, path: 'bm25', observed: []});
  const session = {getSessionGeneration: () => 'meeting', retainOriginals() {}, clearSessionContext() {}, reset() {},
    handleTranscript: segment => ({segment}), applySpeakerVerificationOverride: segment => segment};
  const {IntelligenceManager} = loadReplyModule('electron/IntelligenceManager.ts', {
    './IntelligenceEngine': {}, './SessionTracker': {}, './MeetingPersistence': {},
  });
  const manager = Object.assign(Object.create(IntelligenceManager.prototype), {engine, session});
  const reset = ipcHandler('reset-intelligence', {appState: {getIntelligenceManager: () => manager}});
  const calls = [], events = [];
  const reply = '{"shouldRespond":true,"evidence":"insufficient","reply":"谁负责验收？","sourceIds":[]}';
  const pending = Promise.withResolvers();
  Object.assign(engine, {
    session,
    llmHelper: {isLocalOnly: () => false, getCurrentModel: () => 'natively', getCurrentModelExecutionKind: () => 'cloud',
      generateContentStructured: async (prompt, options) => {
        assert.ok(options.canSend() && options.claimDispatch());
        const turn = JSON.parse(prompt.split('\n').at(-1)).q;
        calls.push({turn, signal: options.abortSignal});
        return turn === '第二句' ? pending.promise : reply;
      }},
    emit: (_channel, event) => events.push(event),
    cancelDynamicActionGateRuns() {}, clearSpeculativeAnswerState() {},
    dynamicActionContinuationService: {cancelForContext() {}},
    detectConfirmAndEmitDynamicActions: () => assert.fail('R2 must not start a dynamic action'),
    runSkillWatcher: () => assert.fail('R2 must not start the skill watcher'),
  });
  t.after(() => engine.setRealtimeReplyEnabled(false));
  engine.beginMeetingAutomation();
  engine.setRealtimeReplyEnabled(true);
  engine.setDynamicActionContext({sessionId: 'meeting', modeId: mode.id, modeTemplateType: mode.templateType});
  const running = engine.realtimeReply;
  const enter = async text => {
    engine.handleTranscript({speaker: 'interviewer', final: true, timestamp: Date.now(), text, segmentId: text});
    t.mock.timers.tick(350);
    await new Promise(setImmediate);
  };
  await enter('第一句');
  assert.equal(events[0].type, 'show');
  assert.equal((await reset()).success, true);
  assert.deepEqual(events[1], {type: 'retract', key: events[0].key});
  assert.equal(engine.realtimeReply, running);

  await enter('第二句');
  assert.equal((await reset()).success, true);
  assert.equal(calls[1].signal.aborted, true);
  pending.resolve(reply);
  await new Promise(setImmediate);
  assert.deepEqual(events.map(event => event.type), ['show', 'retract']);
  await enter('第三句');
  assert.deepEqual(calls.map(call => call.turn), ['第一句', '第二句', '第三句']);
  assert.equal(events[2].type, 'show');
  assert.equal(engine.dynamicActionEngine, null);

  manager.reset();
  assert.equal(engine.realtimeReply, undefined);
});

for (const [label, template, meetingTurns] of [
  ['General', 'general', ['总结一下刚才决定了什么？', '我先念一下评分标准，再请贵方说明交付日期。']],
  ['Sales', 'sales', ['请给我发一份报价单。', '技术要求和部署环境有哪些？', '把刚才那批订单的退款取消了。']],
  ['FDE', 'fde', ['QMS 的审计和权限要怎么做安全评审？', '上次安全评审是哪一天通过的？']],
  ['自定义', 'sales', ['请提供蓝鲸单。']],
]) for (const path of ['bm25', 'hybrid']) {
  test(label + ' / ' + path + ' uses only R2 and switches context and evidence by mode ID', async t => {
    t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 10_000});
    const realMode = {id: 'mode-a', templateType: template, customContext: '甲项目售前角色',
      intentKeywords: label === '自定义' ? [{intent: 'sales_quote_request', keywordsCsv: '蓝鲸单'}] : []};
    const newMode = {...realMode, id: 'mode-b', customContext: '乙项目交付角色', intentKeywords: []};
    let active = realMode;
    const files = [realMode, newMode].map((mode, i) => ({
      id: 'file-' + i, modeId: mode.id, fileName: '日程', contentVersion: 'v1', content: '现场演示场地在' + (i ? '乙会议室。' : '甲会议室。'),
    }));
    const listeners = new Set();
    const modeFiles = (mode, ids) => files.filter(file => file.modeId === mode.id && (!ids || ids.includes(file.id)));
    const modes = {getActiveMode: () => active, getContextReferenceFiles: modeFiles,
      getContextReferenceFileVersions: modeFiles,
      onContextChanged: listener => {listeners.add(listener); return () => listeners.delete(listener);}};
    let settingsChanged, scopes = {};
    let selectedModel = 'natively';
    const settings = {get: () => scopes, hasLoadError: () => false,
      onConfigurationChanged: fn => {settingsChanged = fn; return () => {settingsChanged = undefined;};}};
    const observed = [], requests = [];
    const engine = matrixOwner({modes, settings, path, observed});
    Object.assign(engine, {
      session: {getSessionGeneration: () => 'meeting', retainOriginals() {},
        handleTranscript: segment => ({segment, historical: segment.historical}),
        applySpeakerVerificationOverride: segment => segment},
      llmHelper: {isLocalOnly: () => false, getCurrentModel: () => selectedModel, getCurrentModelExecutionKind: () => 'cloud',
        generateContentStructured: async (prompt, options) => {
          assert.equal(options.qcloudRequestClass, 'realtime_reply');
          assert.equal(options.canSend(), true);
          assert.equal(options.claimDispatch(), true);
          const data = JSON.parse(prompt.split('\n').at(-1));
          const hasModeData = data.modeContext || Object.keys(data.materials).length > 0;
          assert.deepEqual(options.dataScopes, hasModeData ? ['transcript', 'reference_files'] : ['transcript']);
          requests.push(data);
          return '{"shouldRespond":false,"evidence":"not_required","reply":"","sourceIds":[]}';
        }},
      cancelDynamicActionGateRuns() {}, clearSpeculativeAnswerState() {},
      dynamicActionContinuationService: {cancelForContext() {}},
      emit() {}, runSkillWatcher: () => assert.fail('R2 must not start the skill watcher'),
      invalidateActionSource: () => assert.fail('R2 must not touch legacy evidence'),
      detectConfirmAndEmitDynamicActions: () => assert.fail('R2 must not start a dynamic action'),
    });
    t.after(() => engine.setRealtimeReplyEnabled(false));
    engine.beginMeetingAutomation();
    engine.setRealtimeReplyEnabled(true);
    engine.setDynamicActionContext({sessionId: 'first', modeId: active.id, modeTemplateType: template});
    assert.ok(engine.realtimeReply);
    assert.equal(engine.dynamicActionEngine,null);
    assert.equal(requests.length, 0);
    let turnId = 0;
    const enter = (text, historical = false) => engine.handleTranscript({
      speaker: 'interviewer', final: true, timestamp: Date.now(), text, historical,
      segmentId: String(++turnId),
    });
    const flush = async () => {
      t.mock.timers.tick(350);
      await new Promise(setImmediate);
    };
    enter('原定现场演示，材料已发给执行团队。', true);
    for (let i = 0; i < 8; i++) enter('继续讨论第' + i + '项。', true);
    await new Promise(setImmediate);
    for (const [i, text] of meetingTurns.entries()) {
      enter(text);
      await flush();
      assert.equal(requests.length, i + 1);
      assert.equal(requests.at(-1).q, text);
      assert.equal(requests.at(-1).modeContext, realMode.customContext);
    }
    enter('现场演示场地在哪里？');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 1);
    assert.deepEqual(Object.values(requests.at(-1).materials), [files[0].content]);

    active = newMode;
    for (const listener of [...listeners]) listener();
    engine.setDynamicActionContext({sessionId: 'second', modeId: active.id, modeTemplateType: template});
    assert.equal(engine.dynamicActionEngine,null);
    assert.equal(listeners.size,1);
    // The new mode has no ready index when the question begins preparing.
    enter('现场演示场地改了吗？');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 2);
    assert.deepEqual(Object.values(requests.at(-1).materials), []);
    assert.equal(requests.at(-1).modeContext, newMode.customContext);
    enter('请确认现场演示场地。');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 3);
    assert.deepEqual(Object.values(requests.at(-1).materials), [files[1].content]);
    assert.ok(Object.values(requests.at(-1).history).some(row => row.text.includes('现场演示场地在哪里')));

    scopes = {reference_files: false};
    settingsChanged('ai');
    enter('现场演示场地最终定在哪里？');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 4);
    assert.deepEqual(Object.values(requests.at(-1).materials), []);
    assert.equal(requests.at(-1).modeContext, undefined);
    assert.deepEqual(observed, Array(meetingTurns.length + 4).fill(path));
    const running = engine.realtimeReply;
    active = undefined;
    for (const listener of [...listeners]) listener(newMode.id);
    engine.clearDynamicActionContext();
    enter('无模式时的长发言');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 4);
    assert.equal(engine.realtimeReply,running);
    assert.equal(listeners.size,1);

    active = realMode;
    for (const listener of [...listeners]) listener();
    engine.setDynamicActionContext({sessionId: 'restored', modeId: active.id, modeTemplateType: template});
    enter('恢复模式后谁负责验收？');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 5);
    assert.equal(requests.at(-1).q,'恢复模式后谁负责验收？');
    assert.equal(engine.realtimeReply,running);
    assert.equal(engine.dynamicActionEngine,null);
    assert.equal(listeners.size,1);

    selectedModel = 'gpt-4o';
    enter('请确认后续验收的安排。');
    await flush();
    assert.equal(requests.length, meetingTurns.length + 5);
    assert.equal(engine.dynamicActionEngine,null);
  });
}
