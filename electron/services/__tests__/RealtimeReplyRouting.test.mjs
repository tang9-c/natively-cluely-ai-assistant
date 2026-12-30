import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep, setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { ipcHandler } from './helpers/onboardingRuntime.mjs';
const load = name => import(pathToFileURL(resolve('dist-electron/electron', name + '.js')).href);
const {IntelligenceEngine} = await load('IntelligenceEngine');
const {SessionTracker} = await load('SessionTracker');
const {SettingsManager} = await load('services/SettingsManager');
const {ModesManager} = await load('services/ModesManager');
const {LocalEmbeddingProvider} = await load('rag/providers/LocalEmbeddingProvider');
const {RealtimeReplyEngine} = await load('services/realtime-reply/RealtimeReplyEngine');
const {replyMode} = await load('services/realtime-reply/RealtimeReplyMode');
const {MaterialRagRetriever} = await load('services/knowledge/MaterialRagRetriever');
const {DatabaseManager} = await load('db/DatabaseManager');

const SILENCE = '{"shouldRespond":false,"evidence":"not_required","reply":"","sourceIds":[]}';
const fixture = (t, template = 'sales', hooks = {}) => {
  const mode = {id: 'mode', templateType: template, intentKeywords: []};
  const modes = {getActiveMode: () => mode, onContextChanged: () => () => {}};
  t.mock.method(ModesManager, 'getInstance', () => modes);
  t.mock.method(SettingsManager, 'getInstance', () => ({
    get: () => ({}), getLocalIntentEnhancementEnabled: () => false,
    onConfigurationChanged: () => () => {}, hasLoadError: () => false,
  }));
  t.mock.method(LocalEmbeddingProvider.prototype, 'isAvailable', async () => false);
  t.mock.method(LocalEmbeddingProvider.prototype, 'embed', async () => {throw Error('offline fixture');});

  const session = new SessionTracker();
  const calls = [], actions = [];
  const helper = {
    getActiveModel: () => ({provider:'gemini', model:'example'}),
    getCurrentModel: () => 'natively', getCurrentModelExecutionKind: () => 'cloud', isStreamingSupported: () => true,
    setNegotiationCoachingHandler() {}, isLocalOnly: () => false,
    async generateContentStructured(prompt, options) {
      if (hooks.before) await hooks.before(options);
      options.abortSignal?.throwIfAborted();
      if (options.canSend?.() === false || options.claimDispatch?.() === false) throw Error('cancelled');
      calls.push({type: options.qcloudRequestClass, prompt});
      assert.equal(options.qcloudRequestClass, 'realtime_reply');
      return SILENCE;
    },
  };
  const engine = new IntelligenceEngine(helper, session);
  engine.on('dynamic_action_emitted', action => actions.push(action));
  engine.runSkillWatcher = async () => {};
  engine.setDynamicActionContext({sessionId:'first',modeId:mode.id,modeTemplateType:template});
  engine.beginMeetingAutomation();
  engine.setRealtimeReplyEnabled(true);
  assert.ok(engine.realtimeReply);
  t.after(() => engine.freezeMeetingAutomation());
  const input = (id,text,ts=Date.now(),extra={}) => (
    {segmentId:id, text, timestamp:ts, finalizedAt:Date.now(), speaker:'interviewer',final:true,...extra}
  );
  return {session,engine,calls,actions,input};
};

test('a sent turn is not generated again when its final revision asks for a quote', async t => {
  const f = fixture(t);
  const ts = Date.now();
  const first = f.engine.handleTranscript(f.input('first','现场演示什么时候开始',ts));
  await sleep(430);
  assert.deepEqual(f.calls.map(c=>c.type), ['realtime_reply']);
  const merged = f.engine.handleTranscript(f.input('second','，还有请给我发一份报价单。',ts+430));
  assert.equal(merged.mergedIntoPrevious,true);
  assert.equal(merged.segment.segmentId,first.segment.segmentId);
  await sleep(420);
  assert.deepEqual(f.calls.map(c=>c.type), ['realtime_reply']);
});

test('a named request and a cancellation statement reach the model without creating an action', async t => {
  const f=fixture(t);
  for(const [i,text] of ['小周，请给我发一份报价单。','把刚才那批订单的退款取消了。'].entries()) {
    f.engine.handleTranscript(f.input('turn-'+i,text,Date.now()+i*5000));
    await sleep(420);
    assert.equal(f.calls.length,i+1);
    assert.equal(JSON.parse(f.calls.at(-1).prompt.split('\n').at(-1)).q,text);
  }
  assert.deepEqual(f.actions,[]);
});

test('a factual Sales question stays in R2 despite matching generic quote intent', async t => {
  const f = fixture(t);
  f.engine.handleTranscript(f.input('quote','你们的维护费多少钱？'));
  await sleep(440);
  assert.deepEqual(f.calls.map(c=>c.type), ['realtime_reply']);
  assert.deepEqual(f.actions,[]);
});

test('an explicit quote request uses one R2 generation after finals coalesce', async t => {
  const f = fixture(t);
  const ts = Date.now();
  f.engine.handleTranscript(f.input('first','When does the demo start',ts));
  const merged = f.engine.handleTranscript(f.input('second',', and please send quote.',ts+100));
  assert.equal(merged.mergedIntoPrevious,true);
  assert.deepEqual(f.calls, []);
  await sleep(420);
  assert.deepEqual(f.calls.map(c=>c.type), ['realtime_reply']);
  assert.match(f.calls[0].prompt,/please send quote/);
  assert.deepEqual(f.actions,[]);
});

test('disabling the reference scope preserves an in-flight transcript-only first question', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
  const file = {modeId:'id',id:'file',fileName:'price',contentVersion:'v1',content:'年度维护费用。'};
  let referenceFiles = true;
  const modes = {getActiveMode:()=>({id:'id',templateType:'general'}),
    getContextReferenceFiles:()=>[file],
    getContextReferenceFileVersions:()=>[{id:file.id,contentVersion:file.contentVersion}],
    onContextChanged: ()=>()=>{}};
  const actual = replyMode('id','general',modes,()=>referenceFiles);
  const requests = [];
  const engine = new RealtimeReplyEngine({...actual,sessionGeneration:'gen',emit(){},allowed:()=>true,
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:(prompt,opts)=>
      new Promise(resolve=>requests.push({prompt,opts,resolve}))}});
  t.after(()=>engine.stop());
  engine.onFinal({id:'q',revision:0,time:Date.now(),text:'演示场地最终定在哪里？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].opts.dataScopes,['transcript']);
  referenceFiles=false;
  engine.refreshAccess();
  assert.equal(requests[0].opts.canSend(),true);
  assert.equal(requests[0].opts.abortSignal.aborted,false);
  requests[0].resolve(SILENCE);
});

test('disabling the reference scope during indexing discards the snapshot', async t => {
  const file = {modeId:'id',id:'doc',fileName:'price',contentVersion:'v1',content:'资料中确认年度维护费为五万元。'};
  let referenceFiles = true;
  let release, captured;
  const original = MaterialRagRetriever.prototype.prepareLexicalChunks;
  t.mock.method(MaterialRagRetriever.prototype,'prepareLexicalChunks',async function(chunks,signal) {
    captured=signal;
    await new Promise(resolve=>{ release=resolve; });
    await original.call(this,chunks,signal);
  });
  const modes = {getActiveMode:()=>({id:'id',templateType:'general'}),
    getContextReferenceFiles:()=>[file],
    getContextReferenceFileVersions:()=>[{id:file.id,contentVersion:file.contentVersion}],
    onContextChanged: ()=>()=>{}};
  const binding = replyMode('id','general',modes,()=>referenceFiles);
  const stop=binding.watch(()=>{});
  t.after(stop);
  await setImmediate();
  assert.ok(release && !captured.aborted);
  const query=()=>binding.materials('年度维护费',new AbortController().signal);
  assert.deepEqual(await query(), []);
  referenceFiles=false;
  const disabled=binding.prepareMaterials();
  await disabled;
  assert.ok(captured.aborted);
  await setImmediate();
  release();
  await setImmediate();
  assert.deepEqual(await query(),[]);
  assert.equal(binding.valid([{kind:'reference_files',id:'doc',revision:'v1',chunkIndex:0,text:file.content}]),false);
});

test('deleting one mode reference cancels only prompts that include that version', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10_000});
  let files = [
    {modeId:'id', id:'a', fileName:'场地', contentVersion:'v1', content:'蓝鲸专场安排在甲号厅。'},
    {modeId:'id', id:'b', fileName:'网络', contentVersion:'v1', content:'星河链路默认离线。'},
  ];
  let changed;
  const reads = [], versionReads = [];
  const mode = replyMode('id', 'general', {
    getActiveMode:()=>({id:'id',templateType:'general'}),
    getContextReferenceFiles:(_mode,ids)=>{reads.push(ids);return files.filter(file=>(!ids || ids.includes(file.id)));},
    getContextReferenceFileVersions:(_mode,ids)=>{versionReads.push(ids);return files.filter(file=>(!ids || ids.includes(file.id)));},
    onContextChanged: fn=>{changed=fn;return ()=>{changed=undefined;};},
  },()=>true);
  const events=[], sent=[];
  const engine=new RealtimeReplyEngine({...mode,sessionGeneration:'meeting',allowed:()=>true,emit:e=>events.push(e),
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:(prompt,opts)=>
      new Promise(resolve=>sent.push({prompt,opts,resolve}))}});
  t.after(()=>engine.stop());
  await setImmediate();
  engine.onFinal({id:'q',revision:0,time:Date.now(),text:'蓝鲸专场安排在哪里？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.equal(sent.length,1);
  assert.deepEqual(Object.values(JSON.parse(sent[0].prompt.split('\n').at(-1)).materials),[files[0].content]);
  assert.deepEqual(reads, [['a','b']]);
  assert.equal(sent[0].opts.canSend(),true);
  assert.ok(sent[0].opts.claimDispatch());
  assert.deepEqual(reads, [['a','b']]);
  assert.deepEqual(versionReads, [undefined,['a'],['a']]);
  files=files.filter(file=>file.id==='a');
  changed('id');
  assert.equal(sent[0].opts.canSend(),true);
  sent[0].resolve('{"shouldRespond":true,"evidence":"confirmed","reply":"甲号厅。","sourceIds":["m1"]}');
  await setImmediate();
  const key=events.at(-1)?.key;
  assert.ok(engine.read(key));
  files=[];
  changed('id');
  assert.equal(sent[0].opts.canSend(),false);
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.ack(key),null);
});

test('mode reference content is never re-read at boundaries and a changed version cannot be acknowledged',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:10_000});
  const file={modeId:'id',id:'a',fileName:'报价',contentVersion:'v1',content:'蓝鲸专场报价三万元。'};
  let reads=0, versionReads=0;
  const mode=replyMode('id','general',{
    getActiveMode:()=>({id:'id',templateType:'general'}),
    getContextReferenceFiles:()=>{reads++;return [file];},
    getContextReferenceFileVersions:()=>{versionReads++;return [{id:file.id,contentVersion:file.contentVersion}];},
  },()=>true);
  await mode.prepareMaterials();
  reads=0;
  versionReads=0;
  const requests=[],events=[];
  const engine=new RealtimeReplyEngine({...mode,watch:undefined,sessionGeneration:'meeting',allowed:()=>true,emit:event=>events.push(event),
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:(prompt,opts)=>
      new Promise(resolve=>requests.push({prompt,opts,resolve}))}});
  t.after(()=>engine.stop());
  engine.onFinal({id:'q',revision:0,time:Date.now(),text:'蓝鲸专场报价多少？',speaker:'other'});
  t.mock.timers.tick(350);
  await setImmediate();
  assert.equal(requests.length,1);
  assert.equal(reads,0);
  const {opts,resolve}=requests[0];
  assert.equal(opts.canSend(),true);
  assert.equal(opts.claimDispatch(),true);
  assert.equal(versionReads,2);
  resolve('{"shouldRespond":true,"evidence":"confirmed","reply":"三万元。","sourceIds":["m1"]}');
  await setImmediate();
  assert.equal(versionReads,3);
  const key=events.at(-1).key;
  assert.ok(engine.read(key));
  assert.equal(versionReads,4);
  file.content='新版只供内部查看。';
  file.contentVersion='v2';
  assert.equal(engine.ack(key,()=>assert.fail('stale record')),null);
  assert.equal(versionReads,5);
  assert.equal(opts.canSend(),false);
  assert.equal(reads,0);
});

test('mode deletion clears automation only when the active mode was deleted', async () => {
  const calls=[];
  const deleted={modes:1,referenceFiles:0,metadata:0,noteSections:0,intentKeywords:0};
  const handler=ipcHandler('modes:delete',{
    require:()=>({ModesManager:{getInstance:()=>({getActiveMode:()=>({id:'active'}),deleteMode:()=>deleted})}}),
    appState:{getIntelligenceManager:()=>({
      clearDynamicActionContext:()=>calls.push('actions'),clearSessionContext:()=>calls.push('context'),
    })},
    broadcast:(name,details)=>calls.push([name,{...details}]),
  });
  assert.deepEqual({...await handler({},'other')},{success:true,deleted});
  assert.deepEqual(calls,[]);
  assert.deepEqual({...await handler({},'active')},{success:true,deleted});
  assert.deepEqual(calls,['actions','context',['mode-changed',{id:null,name:null}]]);
});

test('filtered SQLite reference reads constrain IDs within the active mode', t => {
  const Database = createRequire(import.meta.url)('better-sqlite3');
  const db = new Database(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE mode_reference_files (
    id TEXT PRIMARY KEY, mode_id TEXT, content TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  INSERT INTO mode_reference_files(id,mode_id,content)
    VALUES ('approved','active','public'),('private','active','secret'),('other','elsewhere','other');`);
  const get = DatabaseManager.prototype.getReferenceFiles.bind({db});
  assert.deepEqual(get('active',[],['approved','other']).map(row=>row.id),['approved']);
  assert.deepEqual(get('active',[],[]),[]);
  assert.deepEqual(get('active').map(row=>row.id),['approved','private']);
});

test('merging while R2 is queued sends only the revised utterance through R2', async t => {
  let queued, release;
  const locked = new Promise(resolve => { release = resolve; });
  const firstQueue = new Promise(resolve => { queued = resolve; });
  let invocation=0;
  const f=fixture(t,'sales',{before: async options=>{
    if (options.qcloudRequestClass==='realtime_reply' && ++invocation===1){
      queued(options);
      await locked;
    }
  }});
  const ts=Date.now();
  const first=f.engine.handleTranscript(f.input('a','现场演示什么时候开始',ts));
  const options=await firstQueue;
  const merged=f.engine.handleTranscript(f.input('b','，还有请给我发一份报价单。',ts+430));
  assert.equal(merged.mergedIntoPrevious,true);
  assert.equal(merged.segment.segmentId,first.segment.segmentId);
  assert.equal(f.calls.length,0);
  assert.equal(options.abortSignal.aborted,true);
  release();
  await sleep(440);
  assert.deepEqual(f.calls.map(c=>c.type),['realtime_reply']);
  assert.match(f.calls[0].prompt,/现场演示什么时候开始.*报价单/);
  assert.deepEqual(f.actions,[]);
});

test('FDE factual questions use R2 without consulting the legacy gate', async t=>{
  const f=fixture(t,'fde');
  f.engine.handleTranscript(f.input('fde','你们的生产环境在哪个区域？'));
  await sleep(450);
  assert.deepEqual(f.calls.map(c=>c.type),['realtime_reply']);
  assert.equal(f.actions.length,0);
});

test('selecting a stale mode id clears the automation binding', async ()=>{
  let active={id:'existing'}, cleared=0;
  const handler=ipcHandler('modes:set-active',{
    require: name=>name.includes('ModesManager')?{ModesManager:{getInstance:()=>({
      setActiveMode:()=>{active=null;}, getActiveMode:()=>active,
    })}}:{telemetryService:{track(){}}},
    appState:{getIntelligenceManager:()=>({clearSessionContext(){},clearDynamicActionContext(){cleared++;}})},
    broadcast(){},
  });
  assert.equal((await handler({},'removed')).success,true);
  assert.equal(active,null);
  assert.equal(cleared,1);
});

test('existing SQLite mode scope and model permission govern queued material requests', async t=>{
  const Database=createRequire(resolve('package.json'))('better-sqlite3');
  const db=new Database(':memory:');
  const state=Object.assign(Object.create(DatabaseManager.prototype),{db});
  ModesManager.__setDatabaseForTests(state);
  t.after(()=>{ModesManager.__setDatabaseForTests(null);db.close();});
  db.exec(`CREATE TABLE modes(id TEXT PRIMARY KEY, template_type TEXT, name TEXT, is_active INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE mode_reference_files(id TEXT PRIMARY KEY, mode_id TEXT, file_name TEXT, content TEXT, created_at TEXT);
    CREATE TABLE mode_reference_file_metadata(reference_file_id TEXT PRIMARY KEY, doc_subtype TEXT);
    CREATE TABLE mode_intent_keywords(id TEXT PRIMARY KEY,mode_id TEXT,intent TEXT,keywords_csv TEXT,updated_at TEXT,created_at TEXT);
    INSERT INTO modes(id,template_type,name,is_active) VALUES ('demo','recruiting','synthetic',1), ('other','general','other',0);
    INSERT INTO mode_reference_files VALUES
      ('a','demo','meeting','蓝鲸演示安排在甲号厅。',CURRENT_TIMESTAMP),
      ('b','demo','scorecard','蓝鲸演示安排在乙号厅。',CURRENT_TIMESTAMP),
      ('c','other','meeting','蓝鲸演示安排在丙号厅。',CURRENT_TIMESTAMP);
    INSERT INTO mode_reference_file_metadata VALUES ('b','scorecard');`);
  db.pragma('user_version = 39');
  state.migrateReferenceContentVersions();
  let referenceFiles=true;
  const mode=replyMode('demo','recruiting',ModesManager.getInstance(),()=>referenceFiles);
  const reached=Promise.withResolvers();
  const release=Promise.withResolvers();
  const outbound=[];
  const finished=Promise.withResolvers();
  const engine=new RealtimeReplyEngine({...mode,sessionGeneration:'one',allowed:()=>true,emit(){},
    llm:{isLocalOnly:()=>false,getCurrentModel:()=>'natively', getCurrentModelExecutionKind:()=>'cloud',generateContentStructured:async(prompt,options)=>{
      const {materials}=JSON.parse(prompt.split('\n').at(-1));
      if (options.dataScopes.includes('reference_files')) {
        reached.resolve({materials,options});
        await release.promise;
      }
      if (options.canSend() && options.claimDispatch()) {
        outbound.push({materials,dataScopes:options.dataScopes});
        finished.resolve();
      }
      return SILENCE;
    }}});
  t.after(()=>engine.stop());
  await mode.prepareMaterials();
  engine.onFinal({id:'q',revision:0,time:Date.now(),text:'蓝鲸演示安排在哪里？',speaker:'other'});
  const {materials,options}=await reached.promise;
  assert.deepEqual(Object.values(materials),['蓝鲸演示安排在甲号厅。']);
  assert.deepEqual(options.dataScopes,['transcript','reference_files']);
  referenceFiles=false;
  assert.equal(options.canSend(),false);
  release.resolve();
  await setImmediate();
  assert.deepEqual(outbound,[]);

  engine.onFinal({id:'next',revision:0,time:Date.now(),text:'蓝鲸演示改到哪里？',speaker:'other'});
  await finished.promise;
  assert.deepEqual(outbound,[{materials:{},dataScopes:['transcript']}]);
});

test('a new final replaces a queued turn and its full text reaches R2', async t=>{
  const queued = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f=fixture(t,'sales',{before:async options=>{
    queued.resolve(options);
    await release.promise;
  }});
  t.after(()=>release.resolve());
  f.engine.handleTranscript(f.input('quote','请给我发一份报价单。'));
  const options=await queued.promise;
  f.engine.handleTranscript(f.input('withdraw','请把刚才的报价单撤回。'));
  assert.equal(options.abortSignal.aborted,true);
  release.resolve();
  await setImmediate();
  await sleep(430);
  assert.equal(f.calls.length,1);
  assert.equal(JSON.parse(f.calls[0].prompt.split('\n').at(-1)).q,'请把刚才的报价单撤回。');
  assert.deepEqual(f.actions,[]);
});

test('requesting an artifact in the manual chat still uses the explicit manual stream',async t=>{
  for(const [template,question,answer] of [
    ['sales','请根据会议已经确认的条件起草报价邮件。','报价邮件草稿'],
    ['fde','请根据会议已经确认的范围整理安全评审清单。','安全评审清单'],
  ]){
    await t.test(template, async subtest=>{
      const f=fixture(subtest,template);
      const requests=[], events=[];
      const chat=ipcHandler('gemini-chat-stream',{
        _chatStreamId:0,CREATOR_PROBE_RE:/^$/,IDENTITY_PROBE_RE:/^$/,CHAT_MODE_PROMPT:'chat',
        resolveChatPromptOptions:()=>({}),
        resolveUploadedMaterialChatContext:async (_sender,_message,context)=>({context}),
        appState:{
          processingHelper:{getLLMHelper:()=>({async *streamChatWithFileGrants(_id,message,_images,context){
            requests.push({message,context});
            yield answer;
          }})},
          getIntelligenceManager:()=>({
            getFormattedContext:()=> '会议中的已确认条件',
            addTranscript:(segment,manual)=>{
              assert.equal(manual,true);
              f.session.addTranscript(segment);
            },
            addAssistantMessage:message=>f.session.addAssistantMessage(message),
            logUsage(){},
          }),
        },
      });
      await chat({sender:{id:1,send:(name,value)=>events.push([name,value])}},question);
      assert.deepEqual(requests,[{message:question,context:'会议中的已确认条件'}]);
      assert.deepEqual(events.map(([name])=>name),['gemini-stream-token','gemini-stream-done']);
      assert.equal(events[0][1],answer);
      assert.deepEqual(f.calls,[]);
      assert.deepEqual(f.actions,[]);
    });
  }
});
