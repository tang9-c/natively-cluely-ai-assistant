import assert from 'node:assert/strict';
import test from 'node:test';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';

const { LLMHelper } = loadReplyModule('electron/LLMHelper.ts', {
  electron: {},
  './services/telemetry/TelemetryService': { telemetryService: { track() {} } },
});

function fixture(t, fetch, acquire = async () => {}) {
  t.mock.method(globalThis, 'fetch', fetch);
  const helper = new LLMHelper();
  helper.currentModelId = 'natively';
  helper.nativelyKey = 'private-key';
  helper.getProviderScopePolicy = () => ({ transcript: true });
  helper.rateLimiters.qcloud.acquire = acquire;
  const events = [];
  const run = options => helper.generateContentStructured('private-prompt', {
    providerStrategy: 'selected_model_only', dataScopes: ['transcript'], requestId: 'test', totalTimeoutMs: 100,
    qcloudRequestClass: 'realtime_reply', timingSink: e => events.push(e), ...options,
  });
  return { run, events, helper };
}

test('screenshot permission is checked again after the answer queue, including OCR-only answers', async t => {
  const { ipcHandler } = await import('./helpers/onboardingRuntime.mjs');
  const mocks = { electron:{}, './services/telemetry/TelemetryService':{telemetryService:{track(){}}} };
  mocks['./llm'] = loadReplyModule('electron/llm/index.ts', mocks);
  const { IntelligenceEngine } = loadReplyModule('electron/IntelligenceEngine.ts', mocks);
  const { SessionTracker } = loadReplyModule('electron/SessionTracker.ts', mocks);
  const { helper } = fixture(t, async()=>assert.fail('unexpected transport'));
  helper.currentModelId = 'gpt-4o';
  helper.processImage = async()=>({mimeType:'image/png',data:'c3ludGhldGlj'});
  for (const mode of ['allowed','revoke-image','revoke-ocr']) {
    const session = new SessionTracker();
    session.setMeetingMetadata({doNotPersist:true});
    const engine = new IntelligenceEngine(helper,session);
    engine.getSessionGeneration = () => session.getSessionGeneration();
    engine._setIntentClassificationOptionsForTest({});
    let allowed=true, queues=0, emitted=0;
    const calls=[];
    engine.on('suggested_answer',()=>emitted++);
    helper.getProviderScopePolicy = ()=>({screenshots:allowed,transcript:true});
    helper.rateLimiters.openai.acquire = async()=>{ if (++queues===2 && mode!=='allowed') allowed=false; };
    helper.openaiClient = {chat:{completions:{create:async (body,opts)=>{
      assert.equal(opts?.maxRetries,0);
      calls.push({stream:!!body.stream,image:JSON.stringify(body).includes('c3ludGhldGlj')});
      return body.stream ? [{choices:[{delta:{content:'合成回答'}}]}] : {choices:[{message:{content:'合成识别'}}]};
    }}}};
    const generate=ipcHandler('generate-what-to-say',{
      sanitizeGenerateWhatToSayOptions:x=>x,sanitizeModeEvent:x=>x,
      SettingsManager:{getInstance:()=>({get:()=>helper.getProviderScopePolicy()})},crypto:{randomBytes:()=>''},
      appState:{processingHelper:{getLLMHelper:()=>({consumeChatImageGrants:()=>['package.json']})},
        getIntelligenceManager:()=>engine,getRAGManager(){}},
      prepareWhatToSayContext:async ({imagePaths,abortSignal})=>({
        screenContext:{ocrText:await helper.runVisionRequest('openai','test','',imagePaths[0],abortSignal)},
        validatedImagePaths:mode==='revoke-ocr'?undefined:imagePaths,screenContextStatus:'available',
        citations:[],degradedReasons:[],contextBudgetDegradedReasons:[],businessSystemResult:{kind:'skipped'},
        realtimeContextPlan:{injected:[],omitted:[]},contextNeedDecision:{},
      }),
      getDynamicActionRuntimeValidationPolicy:()=>null,buildDynamicActionRuntimeGrounding:()=>({}),
      DatabaseManager:{getInstance:()=>({saveAnswerContextTrace(){}})},redactForLog:()=>[],
    });
    const response=await generate({sender:{id:1}},'请根据截图回答',['image'],{requestId:mode});
    assert.equal(queues,2,mode);
    const expected=[{stream:false,image:true}];
    if (mode==='allowed') expected.push({stream:true,image:true});
    assert.deepEqual(calls,expected,mode);
    assert.equal(emitted,mode==='allowed'?1:0);
    assert.equal(response.answer, mode==='allowed'?'合成回答':null);
  }
});

test('the registered vision adapter rechecks cancellation after queueing and forwards the signal to the SDK',async t=>{
  const {helper}=fixture(t,async()=>assert.fail('unexpected transport'));
  const creds=new Proxy({}, {get:(_,key)=>()=>key==='getOpenaiApiKey'?'fixture':key==='getCustomProviders'?[]:null});
  const {buildVisionProviders}=loadReplyModule('electron/services/screen/VisionProviderRegistry.ts',{
    electron:{},'../CredentialsManager':{CredentialsManager:{getInstance:()=>creds}},
  });
  const original=globalThis.__nativelyGetLLMHelper;
  globalThis.__nativelyGetLLMHelper=()=>helper;
  t.after(()=>{globalThis.__nativelyGetLLMHelper=original;});
  const provider=buildVisionProviders({mode:'vision_first',localOnly:false,scopeAllowsScreenshots:true}).find(p=>p.id==='openai');
  const delivered=[],queued=[];
  helper.openaiClient={chat:{completions:{create:async(_,opts)=>{
    assert.equal(opts?.maxRetries, 0);
    delivered.push(opts?.signal);return {choices:[{message:{content:'ok'}}]};
  }}}};
  helper.processImage=async()=>({mimeType:'image/png',data:'c3ludGhldGlj'});
  const invoke = signal => provider.invoke({
    signal, optimized: { path: 'package.json' }, userPrompt: 'synthetic', systemPrompt: 'test',
  });
  for (const reason of [new DOMException('frozen','AbortError'), new Error('superseded'), new DOMException('expired','TimeoutError')]) {
    const controller = new AbortController();
    const gate = Promise.withResolvers();
    helper.rateLimiters.openai.acquire = signal => { queued.push(signal); return gate.promise; };
    const pending = invoke(controller.signal);
    assert.equal(queued.at(-1), controller.signal);
    controller.abort(reason);
    gate.resolve();
    await assert.rejects(pending, error => error === reason);
    assert.equal(delivered.length, 0);
  }
  let screenshots = true;
  helper.getProviderScopePolicy = () => ({ screenshots, transcript: true });
  const gate = Promise.withResolvers();
  helper.rateLimiters.openai.acquire = () => gate.promise;
  const pending = invoke(new AbortController().signal);
  screenshots = false;
  gate.resolve();
  await assert.rejects(pending);
  assert.equal(delivered.length, 0);
  screenshots = true;
  const active = new AbortController();
  assert.equal(await invoke(active.signal), 'ok');
  assert.deepEqual(delivered, [active.signal]);
});

test('vision retries and direct Gemini calls recheck permission after preparation', async t => {
  const { helper } = fixture(t, async () => assert.fail('unexpected transport'));
  let allowed = true;
  let calls = 0;
  helper.getProviderScopePolicy = () => ({ screenshots: allowed, transcript: true });
  let attempts;
  helper.client = { models: { generateContent: async ({config}) => {
    attempts = config.httpOptions?.retryOptions?.attempts;
    calls++;
    allowed = false;
    throw Object.assign(new Error('transient'), { status: 429 });
  } } };
  await assert.rejects(helper.runVisionRequest('gemini_flash', 'test', '', 'package.json'));
  assert.equal(calls, 1);
  assert.equal(attempts, 1);
  allowed = true;
  const pending = helper.runVisionRequest('gemini_pro', 'test', '', 'package.json');
  allowed = false;
  await assert.rejects(pending);
  assert.equal(calls, 1);
});

test('a rejected vision request releases its timeout immediately', async t => {
  const { helper } = fixture(t, async () => assert.fail('unexpected transport'));
  const timers = new Set();
  const schedule = globalThis.setTimeout, clear = globalThis.clearTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    const timer = schedule(fn, ms, ...args);
    if (ms === 60000 || ms === 120000) timers.add(timer);
    return timer;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => { timers.delete(timer); clear(timer); });
  t.after(() => timers.forEach(clear));
  helper.openaiClient = { chat: { completions: { create: assert.fail } } };
  helper.claudeClient = { messages: { stream: assert.fail } };
  helper.processImage = async () => ({ mimeType: 'image/png', data: 'YQ==' });
  for (const id of ['openai', 'claude']) {
    const controller = new AbortController();
    helper.rateLimiters[id].acquire = async () => controller.abort();
    await assert.rejects(helper.runVisionRequest(id, 'test', '', 'package.json', controller.signal), {name:'AbortError'});
  }
  assert.equal(timers.size, 0);
});

test('vision cancellation during preparation prevents every remaining cloud transport', async t => {
  const sent = [];
  const transport = () => { sent.push(true); throw Error('unexpected transport'); };
  const { helper } = fixture(t, transport);
  helper.doubaoClient = helper.groqClient = { chat: { completions: { create: transport } } };
  helper.claudeClient = { messages: { stream: transport } };
  helper.client = { models: { generateContent: transport } };
  helper.customProvider = { curlCommand: 'curl -X POST https://fixture.invalid/ -d "{}"' };
  helper.processImage = async () => ({ mimeType: 'image/png', data: 'c3ludGhldGlj' });
  helper.buildQCloudUserContent = async () => 'synthetic';
  for (const name of ['openai', 'groq', 'claude']) helper.rateLimiters[name].acquire = async () => {};
  for (const id of ['doubao','groq_scout','claude','gemini_flash','gemini_pro','custom','natively']) {
    const controller = new AbortController();
    const pending = helper.runVisionRequest(id, 'synthetic', 'test', 'package.json', controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' }, id);
    assert.equal(sent.length, 0, id);
  }
});

test('switching away from QCLOUD stops R2 sends and switching back only resumes on a new turn',async t=>{
  const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  let resume,finish;
  const events=[],sent=[],diagnostics=[];
  const {helper}=fixture(t,async(_url,init)=>{
    sent.push(init.signal);
    return new Promise(resolve=>{finish=()=>resolve(new Response(JSON.stringify({content:JSON.stringify({
      shouldRespond:true,evidence:'insufficient',reply:'需要确认。',sourceIds:[],
    })})));});
  },()=>new Promise(resolve=>{resume=resolve;}));
  const engine=new RealtimeReplyEngine({
    llm:helper,modeId:'general',sessionGeneration:'one',allowed:()=>true,
    materials:async()=>[],thirdParties:()=>[],emit:e=>events.push(e),onDiagnostic:row=>diagnostics.push(row.outcome),
    now:()=>Date.now(),
  });
  t.after(()=>engine.stop());
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const ask=async id=>{
    engine.onFinal({id,time:Date.now(),revision:1,speaker:'other',text:'交期能确认吗？'});
    t.mock.timers.tick(350);
    await settle();
  };
  await ask('queued');
  helper.setModel('gpt-4o');
  resume();await settle();
  assert.equal(sent.length,0);
  await ask('another-cloud-model');
  assert.equal(diagnostics.at(-1),'unavailable');
  assert.equal(sent.length,0);
  helper.setModel('natively');
  await settle();
  assert.equal(sent.length,0);

  await ask('switch-before-send-without-notification');
  helper.currentModelId='gpt-4o';
  resume();await settle();
  assert.equal(diagnostics.at(-1),'unavailable');
  assert.equal(sent.length,0);

  helper.setModel('natively');
  await ask('in-flight');
  resume();await settle();
  helper.setModel('gemini');
  assert.ok(sent[0].aborted);
  finish();await settle();
  assert.deepEqual(events,[]);
  helper.setModel('natively');
  await ask('card');
  resume();await settle();finish();await settle();
  assert.equal(events[0].type,'show');
  helper.setLocalOnlyMode(true);
  assert.equal(events[1].type,'retract');
  assert.equal(engine.read(events[0].key),null);
  assert.equal(engine.ack(events[0].key),null);
});

for (const change of ['revoke', 'expire']) {
  test(`R2 checks permission and deadline after leaving the limiter: ${change}`, async t => {
    const {RealtimeReplyEngine}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    let permitted=true, offset=0, queued=0, sent=0;
    const {helper}=fixture(t,async()=>{
      sent++;
      return new Response('{"content":"{}"}');
    },async()=>{
      queued++;
      // The file watcher or expiry timer has not received its callback yet.
      if(change==='expire') offset=2655;
      else permitted=false;
    });
    helper.getProviderScopePolicy=()=>({transcript:true,reference_files:true});
    const diagnoses=[];
    const engine=new RealtimeReplyEngine({
      llm:helper,modeId:'general',sessionGeneration:'s',thirdParties:()=>[],allowed:()=>true,
      materials:async()=>[{id:'ref',revision:1,kind:'reference_files',text:'合成报价'}],
      now:()=>Date.now()+offset, valid:refs=>permitted || ![...refs].some(s=>s.id==='ref'),
      emit:()=>assert.fail('stale card'),onDiagnostic:row=>diagnoses.push(row.outcome),
    });
    t.after(()=>engine.stop());
    engine.onFinal({id:'q',time:Date.now(),revision:1,speaker:'other',text:'请确认报价。'});
    t.mock.timers.tick(350);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(queued,1);
    assert.equal(sent,0);
    assert.deepEqual(diagnoses,[change==='expire'?'expired':'access_changed']);
  });
}

for (const provider of ['openai','qcloud']) {
  test(`a stopped or expired action cannot dispatch after ${provider} queueing`, async t=>{
    const {WhatToAnswerLLM}=loadReplyModule('electron/llm/WhatToAnswerLLM.ts',{electron:{}});
    let queued=0,sent=0,current=true;
    const controller=new AbortController();
    const {helper}=fixture(t,async()=>{sent++;return new Response('{"content":"ok"}')});
    if(provider==='openai'){
      helper.currentModelId='gpt-4o';
      helper.openaiClient={chat:{completions:{create:async()=>{sent++;return [];}}}};
    }
    helper.rateLimiters[provider].acquire=async()=>{
      queued++;
      if(provider==='openai') controller.abort();
      else current=false;
    };
    const answerer=new WhatToAnswerLLM(helper,{getActiveModeSystemPromptSuffix:()=>'',
      buildActiveModeContextBlock:()=>'',buildRetrievedActiveModeContextBlock:()=>''});
    const stream=answerer.generateStream('合成会议问题',undefined,undefined,undefined,undefined,
      undefined,undefined,undefined,{modeTemplateType:'sales'},undefined,undefined,undefined,
      {requestId:'a',requestSource:'dynamic_action',actionStillCurrent:()=>current,abortSignal:controller.signal});
    await Array.fromAsync(stream).catch(error=>{if(current && !controller.signal.aborted)throw error;});
    assert.equal(queued,1);
    assert.equal(sent,0);
  });
}

test('R2 avoids synchronous progress logs and still emits the provider timings', async t => {
  const {run,events}=fixture(t,async()=>new Response('{"content":"ok"}'));
  const log=t.mock.method(console,'log',()=>{});
  assert.equal(await run(),'ok');
  assert.equal(log.mock.callCount(),0);
  assert.ok(events[0].r2.parsedAt>=events[0].r2.fetchAt);
  assert.equal(await run({qcloudRequestClass:'dynamic_action'}),'ok');
  assert.ok(log.mock.callCount()>0);
});

test('one R2 trial correlates real structured routing and a rejected inner answer without persisting content', async t => {
  const { RealtimeReplyEngine } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyEngine.ts');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const rows = [];
  const { helper } = fixture(t, async () => {
    now += 497;
    return new Response(JSON.stringify({
      choices: [{ finish_reason:'stop', message:{ content:JSON.stringify({
        shouldRespond:true, reply:'', sourceIds:[], evidence:'insufficient',
      }) } }],
    }), {headers:{'x-envoy-upstream-service-time':'465'}});
  }, async () => { now += 7; });
  const engine = new RealtimeReplyEngine({
    sessionGeneration:'test', modeId:'sales', llm:helper,
    allowed:()=>true, thirdParties:()=>[], materials:async()=>[],
    onDiagnostic:row=>rows.push(row), emit:()=>assert.fail('no empty card'),
  });
  t.after(()=>engine.stop());
  engine.onFinal({id:'test', time:performance.timeOrigin+now, revision:1, speaker:'other', text:'私有合同何时到期？'});
  now += 350;
  t.mock.timers.tick(350);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.deepEqual([row.outcome,row.rejection,row.finishReason],['protocol_rejected','empty_reply','stop']);
  assert.deepEqual([row.generationStartMs,row.queueMs,row.dequeuedMs,row.sentMs,row.headersMs,row.upstreamMs,
    row.firstChunkMs,row.bodyEndMs,row.parsedMs,row.returnedMs,row.validatedMs],[350,350,357,357,854,465,854,854,854,854,854]);
  assert.doesNotMatch(JSON.stringify(row),/私有|private/);
});

test('R2 splits limiter, fetch, headers, first nonempty chunk, body tail and successful outer parse', async t => {
  let now = 10;
  t.mock.method(performance, 'now', () => now);
  const model = 'doubao-seed-2-0-mini-260428';
  const bytes = new TextEncoder().encode(JSON.stringify({
    model, choices: [{ finish_reason: 'stop', message: { content: 'private-answer' } }],
  }));
  const { run, events } = fixture(t, async () => {
    now = 101;
    const chunks = [new Uint8Array(), bytes.slice(0, 5), bytes.slice(5)];
    return {
      status: 200, ok: true, headers: new Headers({ 'x-envoy-upstream-service-time': '64' }),
      body: { getReader: () => ({ read: async () => {
        now += 5;
        const value = chunks.shift();
        return { done: !value, value };
      } }) },
    };
  }, async () => { now = 21; });
  assert.equal(await run(), 'private-answer');
  assert.deepEqual(events[0].r2, {
    queueAt: 10, dequeuedAt: 21, fetchAt: 21, headersAt: 101, firstChunkAt: 111,
    bodyEndAt: 121, parsedAt: 121, status: 200, upstreamMs: 64, finishReason: 'stop', backend: model,
  });
  assert.deepEqual(events.slice(1).map(e => e.durationMs), [11, 90, 10]);
  assert.ok(events.every(e => e.requestId === 'test'));
  assert.doesNotMatch(JSON.stringify(events), /private-/);
});

test('R2 drops untrusted header, model, finish and body values and never invents a buffered first chunk', async t => {
  const { run, events } = fixture(t, async () => ({
    ok: true, status: 200, headers: new Headers({ 'x-envoy-upstream-service-time': '123private' }),
    text: async () => JSON.stringify({
      model: 'doubao-seed-2-0-mini-260428-private', choices: [{ finish_reason: 'private', message: { content: 'ok' } }],
    }),
  }));
  assert.equal(await run(), 'ok');
  const row = events[0].r2;
  assert.ok(row?.parsedAt >= row?.bodyEndAt);
  for (const key of ['firstChunkAt', 'upstreamMs', 'backend', 'finishReason']) assert.equal(row[key], undefined);
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test('R2 keeps only reached boundaries on limiter, transport, HTTP or JSON failure', async t => {
  const reject = async () => { throw new Error('private-failure'); };
  for (const [acquire, fetch, reached] of [
    [reject, reject, ['queueAt']],
    [undefined, reject, ['queueAt', 'dequeuedAt', 'fetchAt']],
    [undefined, async () => ({ status: 200, ok: true, body: { getReader: () => ({ read: reject }) } }),
      ['queueAt', 'dequeuedAt', 'fetchAt', 'headersAt', 'status']],
    [undefined, async () => new Response('private-error', { status: 502 }),
      ['queueAt', 'dequeuedAt', 'fetchAt', 'headersAt', 'status', 'firstChunkAt', 'bodyEndAt']],
    [undefined, async () => new Response('private-invalid-json'),
      ['queueAt', 'dequeuedAt', 'fetchAt', 'headersAt', 'status', 'firstChunkAt', 'bodyEndAt']],
  ]) {
    const { run, events } = fixture(t, fetch, acquire);
    await assert.rejects(run());
    assert.deepEqual(Object.keys(events[0]?.r2 ?? {}).sort(), reached.sort());
    assert.doesNotMatch(JSON.stringify(events), /private/);
    t.mock.restoreAll();
  }
});

test('an unavailable optional timing header cannot block a valid R2 answer', async t => {
  const { run, events } = fixture(t, async () => ({
    ok: true, status: 200, headers: { get() { throw new Error('private-header'); } },
    text: async () => '{"content":"ok"}',
  }));
  assert.equal(await run(), 'ok');
  assert.equal(events[0].r2.upstreamMs, undefined);
});

test('a failed timing sink cannot break generation, and non-R2 events retain their original contract', async t => {
  const { run, events } = fixture(t, async () => new Response('{"content":"ok"}'));
  assert.equal(await run({ timingSink: () => { throw new Error('observer failed'); } }), 'ok');
  assert.equal(await run({ qcloudRequestClass: undefined }), 'ok');
  assert.deepEqual(events.map(e => e.stage), ['provider_queue_complete', 'provider_first_byte', 'provider_response_complete']);
  assert.ok(events.every(e => !('r2' in e)));
});

test('the outbound claim is made after the limiter and authorization and only one transport can succeed', async t => {
  let transports = 0, claimed = false, allowed = true;
  let gate = Promise.withResolvers();
  const {run} = fixture(t, async () => {
    assert.equal(claimed, true);
    transports++;
    return new Response(JSON.stringify({content:'offline result'}));
  }, () => gate.promise);
  const claimDispatch = () => {
    if (claimed) return false;
    claimed = true;
    return true;
  };
  const options = {claimDispatch, canSend: () => allowed};
  const abort = new AbortController();
  const queued = run({...options, abortSignal:abort.signal});
  assert.equal(claimed, false);
  abort.abort();
  gate.resolve();
  await assert.rejects(queued);
  assert.equal(claimed, false);

  gate = Promise.withResolvers();
  const revoked = run(options);
  allowed = false;
  gate.resolve();
  await assert.rejects(revoked);
  assert.equal(claimed, false);
  assert.equal(transports, 0);

  allowed = true;
  assert.equal(await run(options), 'offline result');
  await assert.rejects(run(options));
  assert.equal(transports, 1);
});

for (const [model, limiter] of [
  ['natively', 'qcloud'],
  ['gpt-4o', 'openai'],
  ['models/gemini-3.1-flash-lite-preview', 'gemini'],
]) {
  test(`R2 refuses a redirect and rechecks access at dispatch for ${model}`, async t => {
    const requests = [];
    const gate = Promise.withResolvers();
    let allowed = true;
    let claims = 0;
    let redirecting = true;
    const { helper, run } = fixture(t, async (url, init) => {
      requests.push({ url: new URL(url), redirect: init.redirect, body: JSON.parse(init.body) });
      if (redirecting) return Response.redirect('https://fixture.invalid/elsewhere', 307);
      if (limiter === 'gemini') return Response.json({ candidates: [{ content: { parts: [
        { thought: true, text: 'internal thought' }, { text: 'offline result' },
      ] } }] });
      return Response.json({ choices: [{ message: { content: 'offline result' } }] });
    });
    t.after(() => helper.scrubKeys());
    helper.currentModelId = model;
    if (limiter === 'openai') {
      helper.setOpenaiApiKey('offline-fixture');
      helper.openaiClient.baseURL = 'https://fixture.invalid/v1';
    } else if (limiter === 'gemini') {
      helper.apiKey = 'offline-fixture';
      helper.client = { vertexai: false, models: { generateContent: () => assert.fail('R2 used the Gemini SDK transport') } };
    }
    helper.rateLimiters[limiter].acquire = () => gate.promise;
    const options = {
      canSend: () => allowed,
      claimDispatch: () => ++claims === 1,
    };
    const queued = run(options);
    allowed = false;
    gate.resolve();
    await assert.rejects(queued);
    assert.equal(claims, 0);
    assert.equal(requests.length, 0);

    allowed = true;
    await assert.rejects(run(options));
    assert.equal(claims, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].redirect, 'error');
    await assert.rejects(run(options));
    assert.equal(requests.length, 1);

    claims = 0;
    redirecting = false;
    assert.equal(await run(options), 'offline result');
    assert.equal(claims, 1);
    assert.equal(requests.length, 2);
    const { url, body } = requests[1];
    if (limiter === 'gemini') {
      assert.ok(url.pathname.endsWith(`/v1alpha/${model}:generateContent`));
      assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'private-prompt' }] }]);
    } else if (limiter === 'openai') {
      assert.equal(body.model, model);
    }
  });
}
