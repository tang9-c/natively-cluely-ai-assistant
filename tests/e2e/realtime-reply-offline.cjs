// Source-only Electron integration fixture. No packaged application, credentials, audio or remote services.
const {app,session,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createRequire}=require('node:module');
const {setTimeout:sleep}=require('node:timers/promises');
const ts=require('typescript');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'r2-electron-'));
app.setPath('userData',temp);
app.setPath('sessionData',temp);
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('host-resolver-rules','MAP * ~NOTFOUND');
const block=()=>{throw Error('Network disabled')};
global.fetch=block;
require('node:net').Socket.prototype.connect=block;
for(const name of ['node:http','node:https'])require(name).get=require(name).request=block;
const source=file=>fs.readFileSync(file,'utf8');
const transpile=file=>ts.transpileModule(source(file),{fileName:file,compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true,jsx:ts.JsxEmit.ReactJSX,
}}).outputText;
require.extensions['.ts']=(mod,file)=>mod._compile(transpile(file),file);
const fromMain=createRequire(path.resolve('electron/main.ts'));
const until=async (check,label)=>{
  for(let i=0;i<100;i++){if(await check())return;await sleep(40);}
  throw Error('Timed out: '+label);
};

async function run(){
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest((d,next)=>next({cancel:!d.url.startsWith('file:')}));
  const {ipcHandler}=await import('../../electron/services/__tests__/helpers/onboardingRuntime.mjs');
  fromMain('./services/telemetry/TelemetryService').telemetryService.configure({enabled:false});
  const {IntelligenceManager}=fromMain('./IntelligenceManager');
  const {DatabaseManager}=fromMain('./db/DatabaseManager');
  const {LocalEmbeddingProvider}=fromMain('./rag/providers/LocalEmbeddingProvider');
  LocalEmbeddingProvider.prototype.isAvailable=async()=>false;
  LocalEmbeddingProvider.prototype.embed=async()=>{throw Error('lexical fixture')};
  let legacy=0,calls=0;
  const actions=[],diagnostics=[];
  let pendingIntent,pendingMaterial,lastAutomaticPrompt;
  let silent=false;
  const reply='现场可容忍的停机时间是多少？';
  let body=reply;
  const manager=new IntelligenceManager({
    setNegotiationCoachingHandler(){},isLocalOnly:()=>false,getCurrentModel:()=> 'natively', getCurrentModelExecutionKind:()=> 'cloud',
    generateMeetingSummary:async()=>null,
    getPromptTier:()=> 'standard', fitContextForCurrentModel:context=>context, async *streamChat(){},
    generateContentStructured:async(prompt,opts)=>{
      if(opts.taskLabel==='intent-classification'){
        return new Promise(resolve=>{pendingIntent={signal:opts.abortSignal,resolve};});
      }
      if(opts.claimDispatch){
        assert.equal(opts.canSend(),true);
        assert.equal(opts.claimDispatch(),true);
      }
      if(opts.qcloudRequestClass==='dynamic_action'){
        legacy++;
        const candidates=JSON.parse(prompt.match(/^candidates: (.+)$/m)?.[1]??'[]');
        return JSON.stringify({actions:candidates.map(c=>({actionType:c.actionType,
          decision:'pass',confidence:0.92,reasons:['offline'],rejectedCandidates:[]}))});
      }
      calls++;assert.equal(opts.qcloudRequestClass,'realtime_reply');
      lastAutomaticPrompt=prompt;
      if(silent)return '{"shouldRespond":false,"evidence":"not_required","reply":"","sourceIds":[]}';
      const input=JSON.parse(prompt.split('\n').at(-1));
      if(Object.keys(input.materials).length){
        assert.ok(opts.dataScopes.includes('reference_files'));
        return new Promise(resolve=>{pendingMaterial={prompt,resolve};});
      }
      return JSON.stringify({shouldRespond:true,evidence:'not_required',reply:body,sourceIds:[]});
    },
  });
  manager.on('dynamic_action_emitted',action=>actions.push(action));
  manager.engine.runSkillWatcher=async()=>{};
  manager.session.sessionStartTime=Date.now()-60000;
  let time=manager.session.sessionStartTime;
  const turn=text=>manager.handleTranscript({speaker:'interviewer',text,final:true,timestamp:time+=5000,finalizedAt:Date.now()});
  const appState={getIntelligenceManager:()=>manager,getWindowHelper:()=>helper,getIsMeetingActive:()=>true,
    isQuitting:()=>true,getOverlayMousePassthrough:()=>false,settingsWindowHelper:{reposition(){}}};
  // Run the real WindowHelper with only its asset directory redirected to a temporary test page.
  const assets=path.join(temp,'fixture','electron');
  fs.mkdirSync(assets,{recursive:true});fs.mkdirSync(path.join(temp,'dist'));
  fs.writeFileSync(path.join(assets,'preload.js'),transpile('electron/preload.ts'));
  fs.writeFileSync(path.join(temp,'dist/index.html'),'<meta charset="utf-8"><style>[role=status]{max-height:8rem;overflow-y:auto;overflow-wrap:anywhere}</style><div id="root"></div>');
  const exports={};
  new Function('exports','require','__dirname',transpile('electron/WindowHelper.ts'))(exports,fromMain,assets);
  const helper=new exports.WindowHelper(appState);
  helper.switchToLauncher=()=>{};
  ipcMain.handle('get-verbose-logging',()=>false);
  for(const channel of ['read-realtime-reply','ack-realtime-reply','dynamic-action:list']) {
    ipcMain.handle(channel,ipcHandler(channel,{appState,recordDynamicActionLifecycle(){}}));
  }
  helper.createWindow();
  const win=helper.getOverlayWindow();
  win.setSize(440,210);win.showInactive();
  await until(()=>!win.webContents.isLoading() && win.isVisible(),'overlay');
  const js=code=>win.webContents.executeJavaScript(code);
  assert.ok(await js('!!window.electronAPI?.ackRealtimeReply'));
  // Load the installed React runtime and the real card in the isolated renderer, without a build.
  const modules={};
  for(const id of ['react','react/jsx-runtime','scheduler','react-dom','react-dom/client']){
    const entry=require.resolve(id);
    const rel=source(entry).match(/require\(['"](.+?\.production\.js)['"]\)/)[1];
    modules[id]=source(path.join(path.dirname(entry),rel));
  }
  modules.card=transpile('src/components/RealtimeReplyCard.tsx');
  await js(`(()=>{
    const modules=${JSON.stringify(modules)},cache={};
    function load(id){if(!cache[id]){const exp=cache[id]={};new Function('exports','require',modules[id])(exp,load);}return cache[id]}
    load('react-dom/client').createRoot(document.getElementById('root')).render(load('react').createElement(load('card').RealtimeReplyCard));
  })()`);
  await sleep(200);
  const {matchesReceipt}=await import(path.resolve('scripts/evaluate-realtime-reply.mjs'));
  const receipts=[];
  const record=manager.session.recordShownReply.bind(manager.session);
  manager.session.recordShownReply=item=>{
    const accepted=record(item);
    if(accepted) receipts.push(item);
    return accepted;
  };
  let key;
  manager.on('realtime_reply',evt=>{
    if(evt.type==='show'){
      key=evt.key;
      if(!win.isVisible()||win.isMinimized())return manager.noteHiddenReply(key,'show');
    }
    win.webContents.send('realtime-reply',evt);
  });
  const history=()=>manager.session.getFullUsage('history');
  manager.setDynamicActionContext({sessionId:'s',modeId:'a',modeTemplateType:'sales'});
  turn('这个价格太高了，我们预算不够');
  await until(()=>actions.some(a=>a.type==='pricing_objection'),'initial legacy action');
  assert.equal(legacy,1);
  const modes=fromMain('./services/ModesManager').ModesManager.getInstance();
  const {id:modeId,templateType:modeTemplateType}=modes.getActiveMode();
  const content='产品报价三万元。';
  const settings=fromMain('./services/SettingsManager').SettingsManager.getInstance();
  modes.addReferenceFile({modeId,fileName:'模式资料',content});
  const other=modes.createMode({name:'其他会议资料',templateType:'sales'});
  modes.addReferenceFile({modeId:other.id,fileName:'另一场会议',content:'内部报价底线两万。'});
  manager.setDynamicActionContext({sessionId:'general',modeId,modeTemplateType});
  turn('这个项目下一步怎么做？');
  await until(()=>pendingIntent,'legacy intent');
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true,sample=>diagnostics.push(sample));
  pendingIntent.resolve('{"intent":"general","confidence":0.9}');
  assert.ok(pendingIntent.signal?.aborted,'old classification must be cancelled on switching to R2');
  turn('产品报价多少？');
  await until(()=>pendingMaterial,'mode reference lexical match');
  assert.doesNotMatch(pendingMaterial.prompt,/内部报价底线/);
  assert.equal(JSON.parse(pendingMaterial.prompt.split('\n').at(-1)).materials.m1,content);
  settings.patchProviderDataScopes({reference_files:false});
  pendingMaterial.resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:content,sourceIds:['m1']}));
  await sleep(170);assert.equal(history().length,0);assert.equal(key,undefined);
  const expectCard=async outcome=>{
    await until(()=>key && diagnostics.some(d=>d.requestId===key.triggerId),outcome);
    assert.deepEqual(diagnostics.filter(d=>d.requestId===key.triggerId).map(d=>d.outcome),[outcome]);
  };
  body=reply.repeat(30);
  turn('担心重启耗时。');
  await expectCard('read_without_ack');
  assert.equal(history().length,0);
  assert.equal(await js('document.querySelector("[role=status]")===null'),true);
  body=reply;
  await js(`document.body.insertAdjacentHTML('beforeend','<div id="cover" style="position:fixed;inset:0;background:black;z-index:50"></div>')`);
  turn('担心重启影响营业。');
  await until(()=>js('!!document.querySelector("[role=status]")'),'covered card');
  await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))');
  assert.equal(await js('document.elementFromPoint(20,15)?.id'),'cover');
  await sleep(80);
  assert.equal(history().length,0,'covered text must not be acknowledged');
  await js('document.getElementById("cover").style.pointerEvents="none"');
  await sleep(250);
  assert.equal(history().length,0,'a click-through cover still hides the text');
  await js('document.getElementById("cover").remove()');
  await until(()=>history().length===1,'first painted ack');
  await expectCard('acknowledged');
  assert.equal(await js('document.querySelector("[role=status]").textContent'),reply);
  assert.equal(await js('window.electronAPI.ackRealtimeReply('+JSON.stringify(key)+')'),false);
  win.hide();await sleep(180);
  key=undefined;
  turn('担心隐藏时误报。');
  await expectCard('show_hidden');
  assert.equal(history().length,1);
  win.showInactive();await sleep(200);
  assert.equal(await js('document.querySelector("[role=status]")===null'),true);
  manager.setDynamicActionContext({sessionId:'rotated',modeId,modeTemplateType});
  const original={speaker:'interviewer',segmentId:'r2-replay',editRevision:0,
    text:'现场停机风险太大。',final:true,timestamp:time+=5000,finalizedAt:Date.now()};
  manager.handleTranscript({...original});
  await until(()=>history().length===2,'second painted ack');
  assert.equal(legacy,1);
  manager.handleTranscript({...original});
  await sleep(450);
  assert.equal(calls,5);
  assert.equal(history().length,2);
  const revised={...original,editRevision:1,finalizedAt:Date.now(),text:'现场停机风险太大，夜间可以操作吗？'};
  manager.handleTranscript({...revised});
  await sleep(450);
  assert.equal(calls,5,'historical edits must not generate a second answer');
  turn('夜间允许停机多久？');
  await until(()=>history().length===3,'next live question painted ack');
  turn('回退前尚未发送。');
  manager.setRealtimeReplyEnabled(false);
  manager.setRealtimeReplyEnabled(true); // A fallback cannot opt back in during this meeting.
  manager.setDynamicActionContext({sessionId:'rotated',modeId:'b',modeTemplateType:'sales'});
  turn('采购预算不够，你们报价太高了。');await sleep(450);
  assert.ok(actions.some(a=>a.sessionId==='rotated'&&a.type==='pricing_objection'));
  assert.equal(legacy,2);assert.equal(calls,6);
  assert.equal(await js('document.querySelector("[role=status]")===null'),true);
  const id=await manager.stopMeeting(),db=DatabaseManager.getInstance();
  await until(()=>db.getMeetingDetails(id)?.isProcessed,'committed');
  const saved=db.getMeetingDetails(id);
  assert.equal(saved.usage.length,3);
  assert.deepEqual(saved.transcript.filter(s=>s.segmentId===original.segmentId).map(s=>[s.editRevision,s.text]),
    [[1,revised.text]]);
  assert.deepEqual(saved.usage.filter(u=>u.metadata.segmentId===original.segmentId).map(u=>[u.metadata.revision,u.question]),
    [[0,original.text]]);
  assert.ok(saved.usage.every(u=>u.answer===reply&&u.metadata.source==='realtime_reply'));
  assert.ok(saved.transcript.every(s=>s.text!==reply));
  const reopened=new (require('better-sqlite3'))(db.getDb().name,{readonly:true,fileMustExist:true});
  try {
    const rows=reopened.prepare('SELECT meeting_id,user_query,ai_response,metadata_json FROM ai_interactions WHERE meeting_id=?').all(id);
    const records=rows.map(row=>({meetingId:row.meeting_id,question:row.user_query,answer:row.ai_response,
      metadata:JSON.parse(row.metadata_json)}));
    assert.equal(records.length,receipts.length);
    for(const display of receipts){
      const matching=records.filter(r=>matchesReceipt({...display,meetingId:id},r));
      assert.equal(matching.length,1);
    }
    assert.equal(new Set(records.map(r=>r.metadata.triggerId)).size,3);
  } finally {reopened.close();}
  const readDb=fn=>{
    const c=new (require('better-sqlite3'))(db.getDb().name,{readonly:true,fileMustExist:true});
    try{return fn(c);}finally{c.close();}
  };

  // Ephemeral meeting: persistence switches off mid-meeting.
  const meetingCount=()=>readDb(c=>c.prepare('SELECT COUNT(*) AS n FROM meetings').get().n);
  assert.equal(meetingCount(),1);
  key=undefined;body=reply;
  manager.session.sessionStartTime=Date.now()-60000;time=manager.session.sessionStartTime;
  manager.setDynamicActionContext({sessionId:'ephemeral',modeId,modeTemplateType});
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true,sample=>diagnostics.push(sample));
  turn('担心上线需要多长时间。');
  await until(()=>history().length===1,'ephemeral first painted ack');
  await expectCard('acknowledged');
  const receiptsBeforeEphemeral=receipts.length;
  manager.setMeetingMetadata({doNotPersist:true});
  key=undefined;
  turn('担心回滚需要多长时间。');
  await expectCard('acknowledged');
  assert.equal(history().length,1,'do-not-persist acknowledgement must stay out of history');
  assert.equal(receipts.length,receiptsBeforeEphemeral);
  assert.equal(calls,8);
  assert.equal(await manager.stopMeeting(),null);
  assert.equal(meetingCount(),1,'do-not-persist meeting must not reach SQLite');
  assert.equal(await js('document.querySelector("[role=status]")===null'),true);

  // Long meeting: transcript compaction happens before R2 is enabled and survives restart.
  time=Date.now()-1200000;
  manager.session.sessionStartTime=time;
  for(let i=0;i<1805;i++){
    manager.addTranscript({speaker:'interviewer',text:`早期会议记录第${i}条。`,final:true,
      timestamp:time+=500,finalizedAt:Date.now()},true);
  }
  await until(()=>manager.session.getRuntimeCounts().epochSummaries===1,'long compaction');
  const runtime=manager.session.getRuntimeCounts();
  assert.equal(runtime.fullSegments,1305);
  assert.equal(runtime.epochSummaries,1);
  manager.setDynamicActionContext({sessionId:'long',modeId,modeTemplateType});
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true,sample=>diagnostics.push(sample));
  key=undefined;
  turn('担心长会重启后记录丢失。');
  await until(()=>history().length===1,'long first painted ack');
  await expectCard('acknowledged');
  key=undefined;
  turn('担心长会重启后摘要缺失。');
  await until(()=>history().length===2,'long second painted ack');
  await expectCard('acknowledged');
  assert.equal(calls,10);
  const longId=await manager.stopMeeting();
  assert.ok(longId);
  await until(()=>db.getMeetingDetails(longId)?.isProcessed,'long committed');
  const longSaved=db.getMeetingDetails(longId);
  assert.equal(longSaved.transcript.length,1307);
  assert.equal(longSaved.transcript.at(-1).text,'担心长会重启后摘要缺失。');
  assert.ok(longSaved.transcript.some(s=>s.text==='早期会议记录第1804条。'));
  assert.ok(longSaved.transcript.every(s=>s.text!=='早期会议记录第0条。'));
  const longReceipts=receipts.filter(r=>r.sessionGeneration===longId);
  assert.equal(longReceipts.length,2);
  assert.ok(longReceipts.every(r=>r.reply===reply));
  readDb(c=>{
    const rows=c.prepare('SELECT meeting_id,user_query,ai_response,metadata_json FROM ai_interactions WHERE meeting_id=?').all(longId);
    const records=rows.map(row=>({meetingId:row.meeting_id,question:row.user_query,answer:row.ai_response,
      metadata:JSON.parse(row.metadata_json)}));
    assert.equal(records.length,longReceipts.length);
    for(const display of longReceipts){
      assert.equal(records.filter(r=>matchesReceipt({...display,meetingId:longId},r)).length,1);
    }
    assert.equal(new Set(records.map(r=>r.metadata.triggerId)).size,longReceipts.length);
    assert.equal(c.prepare('SELECT COUNT(*) AS n FROM transcripts WHERE meeting_id=?').get(longId).n,longSaved.transcript.length);
  });

  // Large mode reference file (over 4 MB) through the full R2 path.
  const bigMarker='蓝鲸方案验收标准';
  const bigContent=bigMarker+'由实施团队在第三阶段完成。'+'常规条款说明。'.repeat(Math.ceil(4*1024*1024/7));
  assert.ok(Buffer.byteLength(bigContent)>4*1024*1024);
  const bigFile=modes.addReferenceFile({modeId,fileName:'大型方案',content:bigContent});
  const [{contentVersion}]=modes.getContextReferenceFileVersions(modes.getActiveMode(),[bigFile.id]);
  settings.patchProviderDataScopes({reference_files:true});
  pendingMaterial=undefined;key=undefined;body=reply;
  manager.session.sessionStartTime=Date.now()-60000;time=manager.session.sessionStartTime;
  manager.setDynamicActionContext({sessionId:'large',modeId,modeTemplateType});
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true,sample=>diagnostics.push(sample));
  turn('蓝鲸方案验收标准是什么？');
  await until(()=>pendingMaterial,'large mode reference lexical match');
  assert.doesNotMatch(pendingMaterial.prompt,/内部报价底线/);
  const bigMaterials=JSON.parse(pendingMaterial.prompt.split('\n').at(-1)).materials;
  assert.ok(Object.keys(bigMaterials).length>0);
  assert.ok(Object.values(bigMaterials).some(t=>t.includes(bigMarker)));
  assert.ok(Object.values(bigMaterials).every(t=>t.length<bigContent.length/100));
  const bigReply='蓝鲸方案验收标准由实施团队在第三阶段完成。';
  pendingMaterial.resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:bigReply,
    sourceIds:Object.keys(bigMaterials)}));
  await until(()=>history().length===1,'large painted ack');
  await expectCard('acknowledged');
  assert.equal(calls,11);
  const bigId=await manager.stopMeeting();
  assert.ok(bigId);
  await until(()=>db.getMeetingDetails(bigId)?.isProcessed,'large committed');
  const bigSaved=db.getMeetingDetails(bigId);
  assert.equal(bigSaved.usage.length,1);
  assert.equal(bigSaved.usage[0].answer,bigReply);
  const bigReceipts=receipts.filter(r=>r.sessionGeneration===bigId);
  assert.equal(bigReceipts.length,1);
  readDb(c=>{
    const rows=c.prepare('SELECT meeting_id,user_query,ai_response,metadata_json FROM ai_interactions WHERE meeting_id=?').all(bigId);
    const records=rows.map(row=>({meetingId:row.meeting_id,question:row.user_query,answer:row.ai_response,
      metadata:JSON.parse(row.metadata_json)}));
    assert.equal(records.length,1);
    assert.equal(records.filter(r=>matchesReceipt({...bigReceipts[0],meetingId:bigId},r)).length,1);
    assert.ok(records[0].metadata.sources.some(s=>s.kind==='reference_files'&&s.id===bigFile.id&&s.revision===contentVersion));
  });
  assert.equal(receipts.length,7);
  assert.equal(diagnostics.filter(d=>d.outcome==='acknowledged').length,receipts.length+1);
  assert.equal(new Set(diagnostics.map(d=>d.requestId)).size,diagnostics.length);
  // All these utterances use the same automatic entry, including after
  // switching templates and activating an instance with custom intent keywords.
  const sales=modes.createMode({name:'销售回归',templateType:'sales'});
  const fde=modes.createMode({name:'交付回归',templateType:'fde'});
  const custom=modes.createMode({name:'自定义销售回归',templateType:'sales'});
  const customRole='独立部署项目的演示角色';
  modes.updateMode(custom.id,{customContext:customRole,
    intentKeywords:[{intent:'sales_quote_request',keywordsCsv:'蓝鲸单'}]});
  const bind=mode=>{
    modes.setActiveMode(mode.id);
    manager.setDynamicActionContext({sessionId:mode.id,modeId:mode.id,modeTemplateType:mode.templateType});
  };
  manager.session.sessionStartTime=Date.now()-60000;time=manager.session.sessionStartTime;
  bind(sales);
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true);
  assert.ok(manager.engine.realtimeReply);
  settings.patchProviderDataScopes({reference_files:true});
  silent=true;
  const priorActions=actions.length;
  for(const [mode,text] of [
    [sales,'请给我发一份报价单。'],
    [sales,'技术要求和部署环境有哪些？'],
    [fde,'QMS 的审计和权限要怎么做安全评审？'],
    [custom,'请提供蓝鲸单。'],
    [custom,'小周，请确认库存。'],
    [custom,'我先念一下评分标准，再请贵方说明交付日期。'],
  ]){
    if(modes.getActiveMode().id!==mode.id)bind(mode);
    const expected=calls+1;
    turn(text);
    await until(()=>calls===expected,'automatic reply in '+mode.templateType);
    assert.ok(manager.engine.realtimeReply);
    assert.equal(manager.engine.dynamicActionEngine,null);
    const input=JSON.parse(lastAutomaticPrompt.split('\n').at(-1));
    assert.equal(input.q,text);
    assert.equal(input.modeContext,modes.getActiveMode().customContext.trim());
    const listed=await js('window.electronAPI.listDynamicActions()');
    assert.deepEqual(listed.actions,[]);
    assert.equal(Object.hasOwn(listed,'manualActions'),false);
    assert.equal(actions.length,priorActions);
  }
  assert.equal(legacy,2);
  assert.equal(calls,17);
  manager.freezeMeetingAutomation();
  console.log('R2_OFFLINE_PASS legacy=2 automatic=17 revoked=1 acknowledged=8 sqlite=6 matched=6 do_not_persist=1 compacted=1 large_material=1 cross_mode_questions=6');
}
const timeout=setTimeout(()=>app.exit(2),120000);
run().then(()=>app.exit(0),err=>{console.error(err);app.exit(1)}).finally(()=>clearTimeout(timeout));
app.on('quit',()=>fs.rmSync(temp,{force:true,recursive:true}));
