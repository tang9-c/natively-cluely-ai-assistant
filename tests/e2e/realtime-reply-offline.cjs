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
  let pendingIntent,pendingMaterial;
  const reply='您能具体说明需要确认哪一点吗？';
  let body=reply;
  const manager=new IntelligenceManager({
    setNegotiationCoachingHandler(){},isLocalOnly:()=>false,getCurrentModelExecutionKind:()=> 'cloud',
    generateMeetingSummary:async()=>null,
    generateContentStructured:async(prompt,opts)=>{
      if(opts.taskLabel==='intent-classification'){
        return new Promise(resolve=>{pendingIntent={signal:opts.abortSignal,resolve};});
      }
      if(opts.qcloudRequestClass==='dynamic_action'){
        legacy++;
        const candidates=JSON.parse(prompt.match(/^candidates: (.+)$/m)?.[1]??'[]');
        return JSON.stringify({actions:candidates.map(c=>({actionType:c.actionType,
          decision:'pass',confidence:0.92,reasons:['offline'],rejectedCandidates:[]}))});
      }
      calls++;assert.equal(opts.qcloudRequestClass,'realtime_reply');
      if(opts.dataScopes.includes('reference_files')){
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
  for(const channel of ['read-realtime-reply','ack-realtime-reply'])ipcMain.handle(channel,ipcHandler(channel,{appState}));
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
  const approved=modes.addReferenceFile({modeId,fileName:'公开信息',content});
  modes.addReferenceFile({modeId,fileName:'保密信息',content:'内部报价底线两万。'});
  const grants=path.join(temp,'grants.json');
  fs.writeFileSync(grants,JSON.stringify([{modeId,revision:3,thirdParties:['小周'],role:'展会顾问',terms:['样品'],
    publish:[{id:approved.id,sha256:require('node:crypto').createHash('sha256').update(content).digest('hex')}]}]));
  Object.assign(process.env,{CUEUP_R2_GRANTS_FILE:grants,CUEUP_R2_ISOLATED:'1',
    ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'});
  manager.setDynamicActionContext({sessionId:'general',modeId,modeTemplateType});
  turn('这个项目下一步怎么做？');
  await until(()=>pendingIntent,'legacy intent');
  manager.beginMeetingAutomation();
  manager.setRealtimeReplyEnabled(true,sample=>diagnostics.push(sample));
  pendingIntent.resolve('{"intent":"general","confidence":0.9}');
  assert.ok(pendingIntent.signal?.aborted,'old classification must be cancelled on switching to R2');
  turn('小周，请确认库存。');await sleep(420);assert.equal(calls,0);
  turn('产品报价多少？');
  await until(()=>pendingMaterial,'approved lexical match');
  assert.match(pendingMaterial.prompt,/展会顾问.*样品/);
  assert.doesNotMatch(pendingMaterial.prompt,/内部报价底线/);
  assert.equal(JSON.parse(pendingMaterial.prompt.split('\n').at(-1)).materials.m1,content);
  modes.deleteReferenceFile(approved.id);
  pendingMaterial.resolve(JSON.stringify({shouldRespond:true,evidence:'confirmed',reply:content,sourceIds:['m1']}));
  await sleep(170);assert.equal(history().length,0);assert.equal(key,undefined);
  const expectCard=async outcome=>{
    await until(()=>key && diagnostics.some(d=>d.requestId===key.triggerId),outcome);
    assert.deepEqual(diagnostics.filter(d=>d.requestId===key.triggerId).map(d=>d.outcome),[outcome]);
  };
  body=reply.repeat(30);
  const verifier=manager.engine.realtimeReply.deps.verifyReply;
  // Exercise the clipping case with a deliberately oversized, synthetic card.
  manager.engine.realtimeReply.deps.verifyReply=result=>result.reply===reply.repeat(30);
  turn('担心重启耗时。');
  await expectCard('read_without_ack');
  manager.engine.realtimeReply.deps.verifyReply=verifier;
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
  turn('嗯。');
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
  assert.equal(diagnostics.filter(d=>d.outcome==='acknowledged').length,receipts.length);
  assert.equal(new Set(diagnostics.map(d=>d.requestId)).size,diagnostics.length);
  console.log('R2_OFFLINE_PASS legacy=2 automatic=6 revoked=1 acknowledged=3 sqlite=3 matched=3');
}
const timeout=setTimeout(()=>app.exit(2),30000);
run().then(()=>app.exit(0),err=>{console.error(err);app.exit(1)}).finally(()=>clearTimeout(timeout));
app.on('quit',()=>fs.rmSync(temp,{force:true,recursive:true}));
