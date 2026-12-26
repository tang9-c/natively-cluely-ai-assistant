import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../../..');
const modulePath = path.resolve(root, 'dist-electron/electron/services/context/WhatToSayContextPreparation.js');

async function loadHelper() {
  return import(`${pathToFileURL(modulePath).href}?t=${Date.now()}`);
}

function decision(overrides = {}) {
  return {
    material: 'not_needed',
    business: 'not_needed',
    screen: 'not_needed',
    confidence: 0.92,
    reason: 'test decision',
    decidedBy: 'dynamic_action_contract',
    ...overrides,
  };
}

function baseInput(overrides = {}) {
  const calls = {
    waitForReady: 0,
    materialFactory: 0,
    materialSearch: 0,
    businessFactory: 0,
    businessResolve: 0,
    screenFactory: 0,
    screenUnderstand: 0,
  };

  return {
    input: {
      question: 'How should I answer?',
      imagePaths: [],
      source: 'dynamic_action',
      modeEvent: {
        productContract: {
          outputType: 'spoken_response',
          contextNeedDecision: decision(),
        },
      },
      providerScopes: {},
      ragManager: {
        isReady: () => true,
        getEmbeddingPipeline: () => ({
          isReady: () => false,
          waitForReady: async () => {
            calls.waitForReady += 1;
          },
        }),
      },
      materialServiceFactory: () => {
        calls.materialFactory += 1;
        return {
          async searchWithDiagnostics() {
            calls.materialSearch += 1;
            return { hits: [] };
          },
        };
      },
      businessSystemServiceFactory: () => {
        calls.businessFactory += 1;
        return {
          async resolve() {
            calls.businessResolve += 1;
            return { kind: 'skipped' };
          },
        };
      },
      screenUnderstandingServiceFactory: () => {
        calls.screenFactory += 1;
        return {
          async understand() {
            calls.screenUnderstand += 1;
            return { status: 'failed', failureReason: 'should_not_run' };
          },
        };
      },
      now: () => Date.now(),
      ...overrides,
    },
    calls,
  };
}

test('prepareWhatToSayContext fast path skips heavy services and embedding readiness wait', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const { input, calls } = baseInput();

  const result = await prepareWhatToSayContext(input);

  assert.equal(result.fastPath, true);
  assert.equal(result.contextNeedDecision.material, 'not_needed');
  assert.equal(result.materialRagAttempted, false);
  assert.equal(result.businessSystemResult.kind, 'skipped');
  assert.equal(result.screenContextStatus, 'not_available');
  assert.equal(calls.waitForReady, 0);
  assert.equal(calls.materialFactory, 0);
  assert.equal(calls.materialSearch, 0);
  assert.equal(calls.businessFactory, 0);
  assert.equal(calls.businessResolve, 0);
  assert.equal(calls.screenFactory, 0);
  assert.equal(calls.screenUnderstand, 0);
  assert.ok(result.timings.totalPrepMs < 100, `expected fast prep under 100ms, got ${result.timings.totalPrepMs}ms`);
});

test('prepareWhatToSayContext required material path searches and preserves citations', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const { input, calls } = baseInput({
    question: 'Share the ROI proof',
    modeEvent: {
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ material: 'required' }),
      },
    },
    materialServiceFactory: () => {
      calls.materialFactory += 1;
      return {
        async searchWithDiagnostics(query, options) {
          calls.materialSearch += 1;
          return {
            hits: [{
              sourceType: 'uploaded_material',
              sourceId: 'mat-1',
              chunkId: 7,
              score: 0.91,
              title: 'ROI proof',
              text: 'Customer ROI improved after rollout.',
              parentText: 'Customer ROI improved after rollout.',
              fileHash: 'hash-1',
              materialUpdatedAt: '2026-07-01T00:00:00Z',
            }],
            options,
            query,
          };
        },
      };
    },
  });

  const result = await prepareWhatToSayContext(input);

  assert.equal(result.fastPath, false);
  assert.equal(calls.materialFactory, 1);
  assert.equal(calls.materialSearch, 1);
  assert.equal(result.materialRagAttempted, true);
  assert.equal(result.uploadedMaterialHitCount, 1);
  assert.equal(result.citations.length, 1);
  assert.match(result.uploadedMaterialContext ?? '', /uploaded_material_context/);
  assert.equal(calls.businessResolve, 0);
});

test('deferred material planning removes citations for omitted candidates', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const longText = '资料中的具体事实和实施说明。'.repeat(500);
  const { input } = baseInput({
    question: '根据资料说明实施方法',
    modeEvent: {
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ material: 'required' }),
      },
    },
    materialServiceFactory: () => ({
      async searchWithDiagnostics() {
        return {
          hits: [
            { sourceType: 'uploaded_material', sourceId: 'mat-1', chunkId: 1, score: 0.9, title: '第一份', text: longText, parentText: longText },
            { sourceType: 'uploaded_material', sourceId: 'mat-2', chunkId: 2, score: 0.8, title: '第二份', text: longText, parentText: longText },
          ],
        };
      },
    }),
  });

  const result = await prepareWhatToSayContext(input);

  assert.deepEqual(result.realtimeContextPlan.injected.map((candidate) => candidate.sourceId), ['mat-1']);
  assert.deepEqual(result.citations.map((citation) => citation.sourceId), ['mat-1']);
});

test('_resetCachesForTest clears cached material contributions between runs', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  const service = WhatToSayContextPreparationService.getInstance();
  service._resetCachesForTest();
  const { input, calls } = baseInput({
    question: 'Share the ROI proof',
    modeEvent: {
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ material: 'required' }),
      },
    },
  });

  await prepareWhatToSayContext(input);
  await prepareWhatToSayContext(input);
  assert.equal(calls.materialSearch, 1, 'same instance should cache identical material lookup');

  service._resetCachesForTest();
  await prepareWhatToSayContext(input);
  assert.equal(calls.materialSearch, 2, 'resetForTest should clear cached material lookup');
});

test('invalidateMaterialCache clears only cached material contributions between runs', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  const service = WhatToSayContextPreparationService.getInstance();
  service._resetCachesForTest();
  const { input, calls } = baseInput({
    question: 'Share the ROI proof',
    modeEvent: {
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ material: 'required' }),
      },
    },
  });

  await prepareWhatToSayContext(input);
  await prepareWhatToSayContext(input);
  assert.equal(calls.materialSearch, 1);

  service.invalidateMaterialCache();
  await prepareWhatToSayContext(input);
  assert.equal(calls.materialSearch, 2);
});

test('material cache is scoped by dynamic action identity', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  const service = WhatToSayContextPreparationService.getInstance();
  service._resetCachesForTest();
  const { input, calls } = baseInput({
    question: 'Share the customer material',
    modeEvent: {
      actionId: 'case-study-action',
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ material: 'required' }),
      },
    },
  });

  await prepareWhatToSayContext(input);
  await prepareWhatToSayContext({
    ...input,
    modeEvent: {
      ...input.modeEvent,
      actionId: 'pricing-action',
    },
  });

  assert.equal(calls.materialSearch, 2, 'different dynamic action ids must not share material cache entries');
});

test('context preparation failures are logged with redaction', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.map((arg) => String(arg)).join(' '));
  };
  try {
    const { input } = baseInput({
      modeEvent: {
        productContract: {
          outputType: 'spoken_response',
          contextNeedDecision: decision({ business: 'required' }),
        },
      },
      businessSystemServiceFactory: () => ({
        async resolve() {
          const error = new Error('business lookup failed');
          error.apiKey = 'sk-test-secret-12345678901234567890';
          error.prompt = 'raw customer transcript should not appear';
          throw error;
        },
      }),
    });

    const result = await prepareWhatToSayContext(input);

    assert.equal(result.businessSystemResult.kind, 'fixed_reply');
    const joined = warnings.join('\n');
    assert.match(joined, /business_context/);
    assert.match(joined, /business lookup failed/);
    assert.doesNotMatch(joined, /sk-test-secret/);
    assert.doesNotMatch(joined, /raw customer transcript/);
  } finally {
    console.warn = originalWarn;
  }
});

test('dynamic business action resolves every request fresh and uses latestTurn instead of prompt metadata', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const calls = [];
  const { input } = baseInput({
    question: undefined,
    source: 'dynamic_action',
    modeEvent: {
      actionType: 'business_system_query',
      latestTurn: '查一下 PLM 里 golf car 的 BOM 发布了没有',
      retrievalQuery: 'fde business entities golf car BOM',
      productContract: {
        outputType: 'spoken_response',
        contextNeedDecision: decision({ business: 'required' }),
      },
    },
    promptInstruction: '帮我回答客户这个问题',
    businessSystemServiceFactory: () => ({
      async resolve(request) {
        calls.push(request);
        return { kind: 'fixed_reply', status: 'no_result', answer: '未查到匹配结果' };
      },
    }),
  });

  await prepareWhatToSayContext(input);
  await prepareWhatToSayContext(input);

  assert.equal(calls.length, 2, 'business requests must not reuse stale results or swallow repeated writes');
  assert.equal(calls[0].question, '查一下 PLM 里 golf car 的 BOM 发布了没有');
  assert.notEqual(calls[0].question, input.promptInstruction);
  assert.notEqual(calls[0].question, input.modeEvent.retrievalQuery);
});

test('explicit business source passes only the typed question to the shared service', async () => {
  const { prepareWhatToSayContext } = await loadHelper();
  let request;
  const { input, calls } = baseInput({
    source: 'overlay',
    businessSystemSourceId: 'crm-1',
    question: '海尔这单到哪一步了？',
    modeEvent: { latestTurn: '不要把转写加入请求。', productContract: { contextNeedDecision: decision() } },
    businessSystemServiceFactory: () => ({
      async resolve(payload) {
        request = payload;
        return { kind: 'fixed_reply', status: 'not_configured', answer: '数据源不可用' };
      },
    }),
  });

  const result = await prepareWhatToSayContext(input);
  assert.deepEqual(request, { sourceId: 'crm-1', question: input.question });
  assert.equal(result.contextNeedDecision.business, 'required');
  assert.equal(result.businessSystemResult.kind, 'fixed_reply');
  assert.equal(calls.materialFactory, 0);
  assert.equal(calls.screenFactory, 0);
});

test('cancelled OCR cannot populate the next request’s screenshot cache', async () => {
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  const controller = new AbortController();
  let reads = 0;
  const { input } = baseInput({
    imagePaths: [fileURLToPath(import.meta.url)], userDataDir: __dirname, validateImagePath: () => ({ isValid: true }),
    modeEvent: { productContract: { contextNeedDecision: decision({ screen: 'required' }) } },
    screenSettings: { getScreenUnderstandingMode: () => 'vision_first', getTechnicalInterviewVisionFirst: () => false },
    screenCredentials: {},
    screenUnderstandingServiceFactory: () => ({
      async understand() {
        if (++reads === 1) controller.abort();
        return { status: 'available', ocrText: reads === 1 ? 'old' : 'current' };
      },
    }),
  });
  await assert.rejects(prepareWhatToSayContext({ ...input, abortSignal: controller.signal }), { name: 'AbortError' });
  assert.equal((await prepareWhatToSayContext(input)).screenContext?.ocrText, 'current');
});

test('screen readiness cache detects replacement at the same path', async t => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'screen-context-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'screen.png');
  const { prepareWhatToSayContext, WhatToSayContextPreparationService } = await loadHelper();
  WhatToSayContextPreparationService.getInstance()._resetCachesForTest();
  let reads = 0;
  const { input } = baseInput({
    screenSettings: {
      getScreenUnderstandingMode: () => 'vision_first',
      getTechnicalInterviewVisionFirst: () => false,
    },
    screenCredentials: {
      anyVisionProviderConfigured: () => true,
      anyLocalVisionProviderConfigured: () => false,
    },
    question: '', imagePaths: [file], userDataDir: dir, validateImagePath: () => ({ isValid: true }),
    modeEvent: { productContract: { outputType: 'spoken_response', contextNeedDecision: decision({ screen: 'required' }) } },
    screenUnderstandingServiceFactory: () => ({
      async understand({ providerPolicy }) {
        if (!providerPolicy.allowScreenshots) return { status: 'failed', failureReason: 'scope_blocked' };
        reads++;
        return { status: 'available', capturedAt: Date.now(), extractedText: await fs.readFile(file, 'utf8') };
      },
    }),
  });
  for (const value of ['first', 'first', 'other']) {
    await fs.writeFile(file, value);
    const result = await prepareWhatToSayContext(input);
    assert.equal(result.screenContext?.extractedText, value);
  }
  assert.equal(reads, 2);
  const blocked = await prepareWhatToSayContext({ ...input, providerScopes: { screenshots: false } });
  assert.equal(blocked.visionFailureReason, 'scope_blocked');
  assert.equal(blocked.screenContext, undefined);
  assert.equal((await prepareWhatToSayContext(input)).screenContext?.extractedText, 'other');
  assert.equal(reads, 2);
  for (const question of ['Meeting A', 'Meeting B']) await prepareWhatToSayContext({...input,question});
  assert.equal(reads, 4);
});
