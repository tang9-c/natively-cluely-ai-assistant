// Phase 3 — verify the wiring between IntelligenceEngine.handleTranscript and
// DynamicActionEngine. Asserts that:
//   1. setDynamicActionContext binds session/mode and engine starts detecting.
//   2. final transcript emits dynamic_action_emitted with a real DynamicAction payload.
//   3. interim (non-final) transcript does NOT emit anything.
//   4. clearDynamicActionContext stops emissions.
//   5. switching session id resets the per-session store (no bleeding).
//   6. accept/dismiss API delegates correctly.
//
// We import compiled JS from dist-electron so the test exercises the same code
// path the Electron main process runs in production.

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { ipcHandler } from './helpers/onboardingRuntime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function loadIntelligenceEngine() {
  const enginePath = path.resolve(__dirname, '../../../dist-electron/electron/IntelligenceEngine.js');
  return import(pathToFileURL(enginePath).href);
}

async function loadSessionTracker() {
  const sessionPath = path.resolve(__dirname, '../../../dist-electron/electron/SessionTracker.js');
  return import(pathToFileURL(sessionPath).href);
}

async function loadDynamicActionEngine() {
  const enginePath = path.resolve(__dirname, '../../../dist-electron/electron/services/dynamic-actions/DynamicActionEngine.js');
  return import(pathToFileURL(enginePath).href);
}

async function loadSignalStateTracker() {
  const trackerPath = path.resolve(__dirname, '../../../dist-electron/electron/services/dynamic-actions/SignalStateTracker.js');
  return import(pathToFileURL(trackerPath).href);
}

async function loadMeetingPersistence() {
  const persistencePath = path.resolve(__dirname, '../../../dist-electron/electron/MeetingPersistence.js');
  return import(pathToFileURL(persistencePath).href);
}

async function loadDynamicActionArtifacts() {
  const artifactPath = path.resolve(__dirname, '../../../dist-electron/electron/services/dynamic-actions/DynamicActionArtifacts.js');
  return import(pathToFileURL(artifactPath).href);
}

async function loadPostCallWorkflow() {
  const workflowPath = path.resolve(__dirname, '../../../dist-electron/electron/services/post-call/PostCallWorkflow.js');
  return import(pathToFileURL(workflowPath).href);
}

// Minimal LLMHelper stub — engine touches getActiveModel, isStreamingSupported,
// and setNegotiationCoachingHandler in its constructor / initializeLLMs path.
// Other LLM methods are unused because we only invoke handleTranscript.
class StubLLMHelper {
  constructor(options = {}) {
    this.structuredResponses = options.structuredResponses ?? [];
    this.structuredCalls = [];
    this.throwStructured = options.throwStructured ?? false;
    this.throwCloudOnly = options.throwCloudOnly ?? false;
    this.structuredError = options.structuredError;
    this.executionKind = options.executionKind ?? 'cloud';
  }
  getActiveModel() { return { provider: 'gemini', model: 'gemini-3-flash' }; }
  getCurrentModelExecutionKind() { return this.executionKind; }
  isStreamingSupported() { return true; }
  setNegotiationCoachingHandler(_fn) { /* no-op for test */ }
  async generateContentStructured(prompt, options) {
    this.structuredCalls.push({ prompt, options });
    if (this.structuredError) throw this.structuredError;
    if (this.throwCloudOnly && options?.requireCloudProvider) throw new Error('No cloud reasoning model available');
    if (this.throwStructured) throw new Error('cloud down');
    const configured = this.structuredResponses.shift();
    if (configured) return configured;
    if (prompt.includes('动态动作语义门控')) {
      const candidatesJson = prompt.match(/^candidates: (.+)$/m)?.[1];
      const candidates = candidatesJson ? JSON.parse(candidatesJson) : [];
      return JSON.stringify({
        actions: candidates.map((candidate) => ({
          actionType: candidate.actionType,
          decision: 'pass',
          confidence: 0.92,
          reasons: ['test_cloud_confirmed_candidate'],
          rejectedCandidates: [],
        })),
      });
    }
    return '{"intent":"general","confidence":0.5}';
  }
  // Other methods that may be referenced during initializeLLMs():
  getGeminiClient() { return null; }
  getOpenAIClient() { return null; }
  getClaudeClient() { return null; }
  getGroqClient() { return null; }
  getOllamaClient() { return null; }
  getModesManager() { return { getActiveMode: () => null, getActiveModeSystemPromptSuffix: () => '' }; }
  getSettingsManager() { return { get: () => null, set: () => {} }; }
}

async function makeEngine(helper = new StubLLMHelper()) {
  const { IntelligenceEngine } = await loadIntelligenceEngine();
  const { SessionTracker } = await loadSessionTracker();
  const session = new SessionTracker();
  const engine = new IntelligenceEngine(helper, session);
  return { engine, session, helper };
}

const waitForAsyncSignals = () => new Promise(resolve => setTimeout(resolve, 80));

function buildStoredDiscoveryAction(overrides = {}) {
  return {
    id: 'parent',
    sessionId: 'session-1',
    modeId: 'sales',
    modeTemplateType: 'sales',
    type: 'discovery_question',
    label: '追问关键问题',
    productContract: { outputType: 'spoken_response', userAction: '追问', riskState: 'normal' },
    confidence: 0.9,
    priority: 0.9,
    evidenceRefs: [],
    status: 'candidate',
    createdAt: Date.now(),
    promptInstruction: '',
    sourceIntent: 'sales_capability_fit',
    latestTurn: '是否支持流体仿真？',
    ...overrides,
  };
}

describe('IntelligenceEngine — dynamic action wiring (Phase 3)', () => {
  test('handleTranscript emits dynamic_action_emitted for matching trigger pack', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));

    engine.setDynamicActionContext({
      sessionId: 'sess-1',
      modeId: 'mode-sales',
      modeTemplateType: 'sales', // matches SALES_TRIGGERS pack in DynamicActionDetector
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
    }, /* skipRefinementCheck */ true);
    await waitForAsyncSignals();

    assert.ok(emitted.length >= 1, `expected ≥1 emitted action, got ${emitted.length}`);
    assert.ok(emitted.every(action => action.speakerConfirmation), 'unknown consequential speech must remain gated');
    const pricing = emitted.find(a => a.type === 'pricing_objection');
    assert.ok(pricing, 'expected a pricing_objection action');
    assert.equal(pricing.modeId, 'mode-sales');
    assert.equal(pricing.sessionId, 'sess-1');
    assert.equal(pricing.modeTemplateType, 'sales');
    assert.equal(pricing.status, 'candidate');
    assert.ok(Array.isArray(pricing.evidenceRefs) && pricing.evidenceRefs.length === 1);
    assert.equal(pricing.evidenceRefs[0].source, 'transcript');
    assert.ok(pricing.evidenceRefs[0].text.includes('价格'));
  });

  test('speaker verification marked as ME skips dynamic action assessment', async () => {
    const { engine } = await makeEngine();
    const calls = [];
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-me',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: true,
        confidence: 0.91,
        threshold: 0.8,
      },
    }, true);
    await waitForAsyncSignals();

    assert.equal(calls.length, 0);
  });

  test('force_me suppresses an in-flight dynamic action gate before it emits', async () => {
    const { engine, session } = await makeEngine();
    const emitted = [];
    const discarded = [];
    const discardedSignals = [];
    let releaseAssessment;
    let assessmentStarted;
    const assessmentStartedPromise = new Promise(resolve => { assessmentStarted = resolve; });
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-force-me-race',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async () => {
        assessmentStarted();
        await new Promise(resolve => { releaseAssessment = resolve; });
        return [buildStoredDiscoveryAction()];
      },
      detectActions: () => [],
      acceptAction: () => null,
      discardSignalsForAssessment: params => { discardedSignals.push(params.sessionId); },
      discardAction: id => { discarded.push(id); },
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });
    const segment = {
      speaker: 'interviewer', text: '这个价格太高了，我们预算不够', timestamp: Date.now(), final: true,
    };
    engine.handleTranscript(segment, true);
    await assessmentStartedPromise;
    assert.equal(session.setSpeakerVerificationOverride({ ...segment, action: 'force_me' }), true);
    engine.handleSpeakerVerificationSessionOverride(session.findEffectiveSpeakerVerificationSegment(segment), 'force_me');
    releaseAssessment();
    await waitForAsyncSignals();

    assert.equal(emitted.length, 0);
    assert.deepEqual(discardedSignals, ['sess-speaker-force-me-race']);
    assert.deepEqual(discarded, ['parent']);
  });

  test('force_not_me removes the old user-attributed action before corrected re-evaluation', async () => {
    const { engine } = await makeEngine();
    const discarded = [];
    const emitted = [];
    const assessments = [];
    const text = '这个价格太高了，我们预算不够';
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-force-not-me',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    const oldAction = buildStoredDiscoveryAction({
      id: 'wrong-user-action',
      sessionId: 'sess-speaker-force-not-me',
      modeId: 'mode-sales',
      type: 'pricing_objection',
      evidenceRefs: [{ source: 'transcript', text, speaker: 'user' }],
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async input => {
        assessments.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      discardAction: id => discarded.push(id),
      getTopActions: () => [oldAction],
      getStore: () => ({ getActiveActions: () => [oldAction] }),
    });

    engine.handleSpeakerVerificationSessionOverride({
      speaker: 'interviewer',
      text,
      timestamp: Date.now(),
      final: true,
    }, 'force_not_me');
    await waitForAsyncSignals();

    assert.deepEqual(discarded, ['wrong-user-action']);
    assert.equal(emitted[0]?.status, 'dismissed');
    assert.equal(assessments.length, 1);
    assert.equal(assessments[0].speaker, 'interviewer');
  });

  test('speaker correction retracts only the action for the confirmed transcript segment', async () => {
    const { engine } = await makeEngine();
    const discarded = [];
    const targetText = '我觉得预算不够';
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-segment-match',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    const earlierAction = buildStoredDiscoveryAction({
      id: 'earlier-valid-action',
      sessionId: 'sess-speaker-segment-match',
      evidenceRefs: [{ source: 'transcript', text: '预算不够', timestamp: 1_000, speaker: 'interviewer' }],
    });
    const correctedAction = buildStoredDiscoveryAction({
      id: 'corrected-action',
      sessionId: 'sess-speaker-segment-match',
      evidenceRefs: [{ source: 'transcript', text: targetText, timestamp: 2_000, speaker: 'user' }],
      speakerConfirmation: { speaker: 'user', timestamp: 2_000, text: targetText },
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [],
      assessSignals: async () => [],
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      discardAction: id => discarded.push(id),
      getTopActions: () => [earlierAction, correctedAction],
      getStore: () => ({ getActiveActions: () => [earlierAction, correctedAction] }),
    });

    engine.handleSpeakerVerificationSessionOverride({
      speaker: 'interviewer',
      text: targetText,
      timestamp: 2_000,
      final: true,
    }, 'force_not_me');
    await waitForAsyncSignals();

    assert.deepEqual(discarded, ['corrected-action']);
  });

  test('force_me removes a late in-flight action from the real dynamic action store', async () => {
    const { engine, session } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const dynamicActionEngine = new DynamicActionEngine();
    let releaseAssessment;
    let assessmentStarted;
    const assessmentStartedPromise = new Promise(resolve => { assessmentStarted = resolve; });
    engine._setDynamicActionEngineForTest(dynamicActionEngine);
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-force-me-real-store',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    dynamicActionEngine.detectSignalCandidates = () => [
      { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
    ];
    dynamicActionEngine.assessSignals = async () => {
      assessmentStarted();
      await new Promise(resolve => { releaseAssessment = resolve; });
      const action = buildStoredDiscoveryAction({
        id: 'late-force-me-action',
        sessionId: 'sess-speaker-force-me-real-store',
        modeId: 'mode-sales',
        modeTemplateType: 'sales',
        type: 'pricing_request',
      });
      dynamicActionEngine.getStore().addAction(action);
      return [action];
    };

    const segment = {
      speaker: 'interviewer', text: '这个价格太高了，我们预算不够', timestamp: Date.now(), final: true,
    };
    engine.handleTranscript(segment, true);
    await assessmentStartedPromise;
    assert.equal(session.setSpeakerVerificationOverride({ ...segment, action: 'force_me' }), true);
    engine.handleSpeakerVerificationSessionOverride(session.findEffectiveSpeakerVerificationSegment(segment), 'force_me');
    releaseAssessment();
    await waitForAsyncSignals();

    assert.deepEqual(dynamicActionEngine.getStore().getAllActions('sess-speaker-force-me-real-store'), []);
  });

  test('discardAction clears signal state without applying dismiss cooldown or inherited evidence', async () => {
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { SignalStateTracker } = await loadSignalStateTracker();
    const signalTracker = new SignalStateTracker();
    const dynamicActionEngine = new DynamicActionEngine(undefined, undefined, signalTracker);
    const action = buildStoredDiscoveryAction({
      id: 'discard-signal-action',
      sessionId: 'sess-discard-signal',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
      type: 'pricing_request',
    });
    signalTracker.assess({
      sessionId: action.sessionId,
      modeTemplateType: action.modeTemplateType,
      signalType: action.type,
      confidence: 0.9,
      evidenceRef: { source: 'transcript', text: 'ME 误触发', timestamp: 1000, speaker: 'interviewer' },
      confirmationSource: 'trigger',
      now: 1000,
    });
    dynamicActionEngine.getStore().addAction(action);

    dynamicActionEngine.discardAction(action.id);
    const nextSignal = signalTracker.assess({
      sessionId: action.sessionId,
      modeTemplateType: action.modeTemplateType,
      signalType: action.type,
      confidence: 0.9,
      evidenceRef: { source: 'transcript', text: '真实客户信号', timestamp: 1100, speaker: 'interviewer' },
      confirmationSource: 'trigger',
      now: 1100,
    });

    assert.deepEqual(dynamicActionEngine.getStore().getAllActions(action.sessionId), []);
    assert.equal(nextSignal.state.confidence, 0.9);
    assert.equal(nextSignal.state.evidenceRefs.length, 1);
    assert.equal(nextSignal.autoSurfaceEligible, false);
  });

  test('discardSignalsForAssessment clears low-confidence ME signal state even when no action was stored', async () => {
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { SignalStateTracker } = await loadSignalStateTracker();
    const signalTracker = new SignalStateTracker();
    const dynamicActionEngine = new DynamicActionEngine(undefined, undefined, signalTracker);
    const sessionId = 'sess-discard-signal-without-action';
    const modeTemplateType = 'sales';
    const signalType = 'pricing_request';

    const meSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: 'ME 低置信误触发', timestamp: 1000, speaker: 'interviewer' },
      latestTurn: 'ME 低置信误触发',
      confirmationSource: 'trigger',
      now: 1000,
    });
    assert.equal(meSignal.shouldStoreAction, false);

    dynamicActionEngine.discardSignalsForAssessment({
      transcript: 'ME 低置信误触发',
      speaker: 'interviewer',
      modeTemplateType,
      sessionId,
      detectedTriggers: [{ trigger: { type: signalType }, match: '低置信误触发', index: 0 }],
      now: 1000,
    });
    const nextSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.9,
      evidenceRef: { source: 'transcript', text: '真实客户信号', timestamp: 1100, speaker: 'interviewer' },
      confirmationSource: 'trigger',
      now: 1100,
    });

    assert.equal(nextSignal.state.confidence, 0.9);
    assert.equal(nextSignal.state.evidenceRefs.length, 1);
    assert.equal(nextSignal.autoSurfaceEligible, false);
  });

  test('discardSignalsForAssessment preserves prior signal state when the current turn was gate-rejected', async () => {
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { SignalStateTracker } = await loadSignalStateTracker();
    const signalTracker = new SignalStateTracker();
    const dynamicActionEngine = new DynamicActionEngine(undefined, undefined, signalTracker);
    const sessionId = 'sess-preserve-prior-signal';
    const modeTemplateType = 'sales';
    const signalType = 'pricing_request';

    signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: '客户第一次价格信号', timestamp: 1000, speaker: 'interviewer' },
      latestTurn: '客户第一次价格信号',
      confirmationSource: 'trigger',
      now: 1000,
    });
    dynamicActionEngine.discardSignalsForAssessment({
      transcript: 'ME 说了一个被 gate 拒绝的价格词',
      speaker: 'user',
      modeTemplateType,
      sessionId,
      detectedTriggers: [{ trigger: { type: signalType }, match: '价格词', index: 0 }],
      now: 1050,
    });
    const nextSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: '客户第二次价格信号', timestamp: 1100, speaker: 'interviewer' },
      latestTurn: '客户第二次价格信号',
      confirmationSource: 'trigger',
      now: 1100,
    });

    assert.equal(nextSignal.state.confidence, 0.84);
    assert.equal(nextSignal.shouldStoreAction, true);
    assert.equal(nextSignal.state.evidenceRefs.length, 2);
  });

  test('discardSignalsForAssessment rolls back only the current same-text ME assessment', async () => {
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { SignalStateTracker } = await loadSignalStateTracker();
    const signalTracker = new SignalStateTracker();
    const dynamicActionEngine = new DynamicActionEngine(undefined, undefined, signalTracker);
    const sessionId = 'sess-preserve-same-text-prior-signal';
    const modeTemplateType = 'sales';
    const signalType = 'pricing_request';
    const repeatedText = '这个价格太高了';

    signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: repeatedText, timestamp: 1000, speaker: 'interviewer' },
      latestTurn: repeatedText,
      confirmationSource: 'trigger',
      now: 1000,
    });
    signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: repeatedText, timestamp: 1100, speaker: 'user' },
      latestTurn: repeatedText,
      confirmationSource: 'trigger',
      now: 1100,
    });
    dynamicActionEngine.discardSignalsForAssessment({
      transcript: repeatedText,
      speaker: 'user',
      modeTemplateType,
      sessionId,
      detectedTriggers: [{ trigger: { type: signalType }, match: repeatedText, index: 0 }],
      now: 1100,
    });
    const nextSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: '客户再次确认价格问题', timestamp: 1200, speaker: 'interviewer' },
      latestTurn: '客户再次确认价格问题',
      confirmationSource: 'trigger',
      now: 1200,
    });

    assert.equal(nextSignal.state.confidence, 0.84);
    assert.equal(nextSignal.shouldStoreAction, true);
    assert.equal(nextSignal.state.evidenceRefs.length, 2);
    assert.deepEqual(nextSignal.state.evidenceRefs.map((evidence) => evidence.speaker), ['interviewer', 'interviewer']);
  });

  test('late force_me action discard preserves rollback-restored same-text prior signal', async () => {
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { SignalStateTracker } = await loadSignalStateTracker();
    const signalTracker = new SignalStateTracker();
    const dynamicActionEngine = new DynamicActionEngine(undefined, undefined, signalTracker);
    const sessionId = 'sess-preserve-prior-after-action-discard';
    const modeId = 'mode-sales';
    const modeTemplateType = 'sales';
    const signalType = 'pricing_request';
    const repeatedText = '这个价格太高了';

    signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: repeatedText, timestamp: 1000, speaker: 'interviewer' },
      latestTurn: repeatedText,
      confirmationSource: 'trigger',
      now: 1000,
    });
    const meSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: repeatedText, timestamp: 1100, speaker: 'user' },
      latestTurn: repeatedText,
      confirmationSource: 'trigger',
      now: 1100,
    });
    assert.equal(meSignal.shouldStoreAction, true);

    const action = buildStoredDiscoveryAction({
      id: 'same-text-late-force-me-action',
      sessionId,
      modeId,
      modeTemplateType,
      type: signalType,
    });
    dynamicActionEngine.getStore().addAction(action);
    dynamicActionEngine.discardSignalsForAssessment({
      transcript: repeatedText,
      speaker: 'user',
      modeTemplateType,
      sessionId,
      detectedTriggers: [{ trigger: { type: signalType }, match: repeatedText, index: 0 }],
      now: 1100,
    });
    dynamicActionEngine.discardAction(action.id, { clearSignalState: false });
    const nextSignal = signalTracker.assess({
      sessionId,
      modeTemplateType,
      signalType,
      confidence: 0.74,
      evidenceRef: { source: 'transcript', text: '客户再次确认价格问题', timestamp: 1200, speaker: 'interviewer' },
      latestTurn: '客户再次确认价格问题',
      confirmationSource: 'trigger',
      now: 1200,
    });

    assert.deepEqual(dynamicActionEngine.getStore().getAllActions(sessionId), []);
    assert.equal(nextSignal.state.confidence, 0.84);
    assert.equal(nextSignal.shouldStoreAction, true);
    assert.equal(nextSignal.state.evidenceRefs.length, 2);
    assert.deepEqual(nextSignal.state.evidenceRefs.map((evidence) => evidence.speaker), ['interviewer', 'interviewer']);
  });

  test('speaker verification integration skips only high-confidence ME, not low-confidence malformed or override non-ME', async () => {
    const cases = [
      {
        label: 'high-confidence-me',
        speakerVerification: {
          provider: 'local-speaker-verification',
          profileId: 'me',
          isMe: true,
          confidence: 0.91,
          threshold: 0.8,
        },
        expectedCalls: 0,
      },
      {
        label: 'low-confidence-me',
        speakerVerification: {
          provider: 'local-speaker-verification',
          profileId: 'me',
          isMe: true,
          confidence: 0.61,
          threshold: 0.8,
        },
        expectedCalls: 1,
      },
      {
        label: 'malformed-me',
        speakerVerification: {
          provider: 'local-speaker-verification',
          profileId: 'me',
          isMe: true,
          confidence: 0.91,
        },
        expectedCalls: 1,
      },
    ];

    for (const item of cases) {
      const { engine } = await makeEngine();
      const calls = [];
      engine.setDynamicActionContext({
        sessionId: `sess-speaker-integration-${item.label}`,
        modeId: 'mode-sales',
        modeTemplateType: 'sales',
      });
      engine._setDynamicActionEngineForTest({
        detectSignalCandidates: () => [
          { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
        ],
        assessSignals: async input => {
          calls.push(input);
          return [];
        },
        detectActions: () => [],
        acceptAction: () => null,
        dismissAction: () => {},
        getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
      });

      engine.handleTranscript({
        speaker: 'user',
        text: '这个价格太高了，我们预算不够',
        timestamp: Date.now(),
        final: true,
        speakerVerification: item.speakerVerification,
      }, true);
      await waitForAsyncSignals();

      assert.equal(calls.length, item.expectedCalls, item.label);
    }

    const { engine, session } = await makeEngine();
    const calls = [];
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-integration-override',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });
    const verifiedMeSegment = {
      speaker: 'user',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: true,
        confidence: 0.91,
        threshold: 0.8,
      },
    };
    session.addTranscript(verifiedMeSegment);
    assert.equal(session.setSpeakerVerificationOverride({
      speaker: verifiedMeSegment.speaker,
      timestamp: verifiedMeSegment.timestamp,
      text: verifiedMeSegment.text,
      action: 'force_not_me',
    }), true);
    engine.handleSpeakerVerificationSessionOverride(session.getEffectiveFullTranscript()[0], 'force_not_me');
    await waitForAsyncSignals();

    assert.equal(calls.length, 1, 'override non-ME must not skip assessment');
  });

  test('low-confidence ME speaker verification continues dynamic action assessment', async () => {
    const { engine } = await makeEngine();
    const calls = [];
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-low-confidence',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: true,
        confidence: 0.41,
        threshold: 0.8,
      },
    }, true);
    await waitForAsyncSignals();

    assert.equal(calls.length, 1);
  });

  test('near-threshold consequential action requires speaker confirmation', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    const timestamp = Date.now();
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-confirmation',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async () => [buildStoredDiscoveryAction({
        id: 'speaker-confirmation-action',
        sessionId: 'sess-speaker-confirmation',
        modeId: 'mode-sales',
        type: 'pricing_objection',
      })],
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了，我们预算不够',
      timestamp,
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: false,
        confidence: 0.7,
        threshold: 0.72,
      },
    }, true);
    await waitForAsyncSignals();

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].speakerConfirmation.speaker, 'interviewer');
    assert.equal(emitted[0].speakerConfirmation.timestamp, timestamp);
    assert.equal(emitted[0].speakerConfirmation.text, '这个价格太高了，我们预算不够');
    assert.equal(typeof emitted[0].speakerConfirmation.segmentId, 'string');
    assert.equal(typeof emitted[0].speakerConfirmation.sessionGeneration, 'string');
  });

  test('manually confirmed non-me identity does not gate a consequential action', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-confirmed',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async () => [buildStoredDiscoveryAction({
        id: 'speaker-confirmed-action',
        sessionId: 'sess-speaker-confirmed',
        modeId: 'mode-sales',
        type: 'pricing_objection',
      })],
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      speakerIdentityCorrection:{identity:'other',source:'user',correctedAt:1},
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: false,
        confidence: 0.3,
        threshold: 0.72,
      },
    }, true);
    await waitForAsyncSignals();

    assert.equal(emitted.length, 1);
    assert.equal(emitted[0].speakerConfirmation, undefined);
  });

  test('malformed or mismatched speaker verification continues dynamic action assessment', async () => {
    for (const [label, speakerVerification] of [
      ['missing threshold', {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: true,
        confidence: 0.91,
      }],
      ['mismatched provider', {
        provider: 'doubao-auc',
        profileId: 'me',
        isMe: true,
        confidence: 0.91,
        threshold: 0.8,
      }],
    ]) {
      const { engine } = await makeEngine();
      const calls = [];
      engine.setDynamicActionContext({
        sessionId: `sess-speaker-${label.replaceAll(' ', '-')}`,
        modeId: 'mode-sales',
        modeTemplateType: 'sales',
      });
      engine._setDynamicActionEngineForTest({
        detectSignalCandidates: () => [
          { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
        ],
        assessSignals: async input => {
          calls.push(input);
          return [];
        },
        detectActions: () => [],
        acceptAction: () => null,
        dismissAction: () => {},
        getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
      });

      engine.handleTranscript({
        speaker: 'user',
        text: '这个价格太高了，我们预算不够',
        timestamp: Date.now(),
        final: true,
        speakerVerification,
      }, true);
      await waitForAsyncSignals();

      assert.equal(calls.length, 1, `${label} metadata must not skip assessment`);
    }
  });

  test('non-ME and missing speaker verification continue dynamic action assessment', async () => {
    const { engine } = await makeEngine();
    const calls = [];
    engine.setDynamicActionContext({
      sessionId: 'sess-speaker-not-me',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'pricing_objection' }, match: '价格太高', index: 0 },
      ],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
      speakerVerification: {
        provider: 'local-speaker-verification',
        profileId: 'me',
        isMe: false,
        confidence: 0.41,
        threshold: 0.8,
      },
    }, true);
    await waitForAsyncSignals();
    engine.handleTranscript({
      speaker: 'user',
      text: '老板也觉得价格偏高，需要重新评估',
      timestamp: Date.now() + 1,
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(calls.length, 2);
  });

  test('repeated high-confidence Chinese dynamic action emits auto card without direct What Should I Say run', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.92,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.94,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    const autoRuns = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.runWhatShouldISay = async (...args) => {
      autoRuns.push(args);
      return 'auto-answer';
    };

    engine.setDynamicActionContext({
      sessionId: 'sess-auto',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了, 老板可能不会批',
      timestamp: Date.now(),
      final: true,
      emotion: 'angry',
      emotionSource: 'sensevoice',
    }, true);
    await waitForAsyncSignals();

    assert.ok(emitted.length >= 1, 'first high-confidence evidence should emit a UI card');
    assert.equal(autoRuns.length, 0, 'ordinary objection should not auto-trigger on first evidence');

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '我们老板肯定也会觉得报价太高',
      timestamp: Date.now() + 100,
      final: true,
      emotion: 'angry',
      emotionSource: 'sensevoice',
    }, true);
    await waitForAsyncSignals();

    assert.ok(emitted.length >= 1, 'dynamic action should still be emitted for UI state');
    const autoAction = emitted.find(a => a.type === 'pricing_objection' && a.autoSurfacePolicy === 'auto');
    assert.ok(autoAction, 'expected pricing_objection action');
    assert.equal(autoAction.autoSurfacePolicy, 'auto');
    assert.equal(autoAction.autoTriggerEligible, true);
    assert.ok(autoAction.promptInstruction.includes('Sales mode'));
    assert.equal(autoRuns.length, 0, 'renderer countdown should trigger answer flow, not main process auto-run');
  });

  test('same high-confidence dynamic action evidence does not direct-run main answer repeatedly', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.92,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.94,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.94,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const autoRuns = [];
    engine.runWhatShouldISay = async (...args) => {
      autoRuns.push(args);
      return 'auto-answer';
    };

    engine.setDynamicActionContext({
      sessionId: 'sess-auto-dedupe',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });

    const segment = {
      speaker: 'interviewer',
      text: '这个价格太高了, 老板可能不会批',
      timestamp: Date.now(),
      final: true,
    };

    engine.handleTranscript(segment, true);
    engine.handleTranscript({ ...segment, timestamp: segment.timestamp + 100 }, true);
    await waitForAsyncSignals();

    assert.equal(autoRuns.length, 0);
  });

  test('local history keeps one preview per rendered card and merges subsequent outcomes', async () => {
    const { engine, session } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const actions = new DynamicActionEngine();
    engine._setDynamicActionEngineForTest(actions);
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    const productContract = {
      userAction: '追问', whyNow: '需求尚不明确', evidenceSummary: '需要进一步确认', outputPromise: '生成追问',
    };
    for (const id of ['silent', 'visible', 'ignored', 'stale', 'answered', 'failed']) {
      actions.getStore().addAction(buildStoredDiscoveryAction({
        id, productContract, expiresAt: Date.now() + (id === 'stale' ? -1 : 60000),
      }));
      if (id !== 'silent') engine.markDynamicActionShown(id);
    }
    engine.markDynamicActionShown('visible');
    engine.dismissDynamicAction('ignored');
    assert.deepEqual(session.getFullUsage(), []);
    engine.acceptDynamicAction('answered', { triggerSource: 'auto_countdown' });
    session.pushUsage({
      type: 'assist', timestamp: Date.now(), answer: '请问具体指标是什么？',
      metadata: { source: 'dynamic_action', actionId: 'answered', generationStatus: 'completed' },
    });
    engine.acceptDynamicAction('failed');
    engine.markDynamicActionGenerationFailed('failed');
    session.pushUsage({ type: 'chat', timestamp: Date.now() + 1, question: '问题', answer: '回答' });
    const history = session.getFullUsage('history');
    assert.deepEqual(history.map(item => item.card?.status ?? item.type),
      ['shown', 'dismissed', 'expired', 'completed', 'generated_failed', 'chat']);
    assert.equal(history[0].question, productContract.userAction);
    assert.equal(history[0].card.evidenceSummary, productContract.evidenceSummary);
    assert.equal(history[3].answer, '请问具体指标是什么？');
    assert.doesNotMatch(JSON.stringify(history), /是否支持流体仿真/);
    session.reset();
    assert.deepEqual(session.getFullUsage('history'), []);
  });

  test('accepted dynamic action records placeholder usage and failure metadata for post-call fallback', async () => {
    const { engine, session } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 'sess-dynamic-action-usage',
      modeId: 'mode-team',
      modeTemplateType: 'team-meet',
    });

    engine.handleTranscript({
      speaker: 'user',
      speakerIdentityCorrection:{identity:'other',source:'user',correctedAt:1},
      text: '我来发发布清单，周五前完成。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    const action = emitted.find((item) => item.type === 'action_item');
    assert.ok(action);
    const accepted = engine.acceptDynamicAction(action.id);
    assert.ok(accepted);
    const failed = engine.markDynamicActionGenerationFailed(action.id);
    assert.ok(failed);

    const usage = session.getFullUsage().filter((item) => item?.metadata?.actionId === action.id);
    assert.equal(usage.length, 2);
    assert.equal(usage[0].metadata.generationStatus, 'accepted');
    assert.equal(usage[0].question, action.productContract.userAction);
    assert.equal(usage[1].metadata.generationStatus, 'generated_failed');
  });

  test('recruiting transcript evidence usage preserves metadata provenance through post-call records', async () => {
    const { engine, session } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const { buildDynamicActionArtifactActionsFromUsage } = await loadMeetingPersistence();
    const { buildDynamicActionArtifacts } = await loadDynamicActionArtifacts();
    const { buildPostCallEnhancements } = await loadPostCallWorkflow();
    const dynamicActionEngine = new DynamicActionEngine();
    engine._setDynamicActionEngineForTest(dynamicActionEngine);
    engine.setDynamicActionContext({
      sessionId: 'recruiting-session',
      modeId: 'recruiting-mode',
      modeTemplateType: 'recruiting',
    });
    dynamicActionEngine.getStore().addAction(buildStoredDiscoveryAction({
      id: 'recruiting-evidence-1',
      sessionId: 'recruiting-session',
      modeId: 'recruiting-mode',
      modeTemplateType: 'recruiting',
      type: 'candidate_evidence_summary',
      label: '生成候选人证据摘要',
      sourceIntent: 'recruiting_bei_evidence_gap',
      latestTurn: '候选人负责灰度方案，结果指标仍待验证。',
      productContract: { outputType: 'checklist', userAction: '生成候选人证据摘要', riskState: 'normal' },
    }));

    assert.ok(engine.acceptDynamicAction('recruiting-evidence-1'));
    const usage = session.getFullUsage().filter((item) => item?.metadata?.actionId === 'recruiting-evidence-1');
    assert.equal(usage.length, 1);
    assert.equal(usage[0].metadata.modeTemplateType, 'recruiting');
    assert.equal(usage[0].metadata.sourceIntent, 'recruiting_bei_evidence_gap');
    assert.equal('retrievalQuery' in usage[0].metadata, false);
    assert.equal('latestTurn' in usage[0].metadata, false);
    assert.equal('transcriptEvidence' in usage[0].metadata, false);

    const actions = buildDynamicActionArtifactActionsFromUsage(usage);
    const artifacts = buildDynamicActionArtifacts({ actions, usage });
    const result = buildPostCallEnhancements({
      modeTemplateType: 'recruiting',
      transcript: [],
      dynamicActionArtifacts: artifacts,
    });

    assert.equal(artifacts[0].modeTemplateType, 'recruiting');
    assert.equal(artifacts[0].sourceIntent, 'recruiting_bei_evidence_gap');
    assert.equal(result.acceptedRecruitingRecords.length, 1);
    assert.equal(result.acceptedRecruitingRecords[0].sourceIntent, 'recruiting_bei_evidence_gap');
  });

  test('active dynamic action suppresses duplicate suggestion-trigger answer for same sales intent', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.92,"reasons":["cloud_confirmed_pricing_objection"],"rejectedCandidates":[]}]}',
        '{"intent":"sales_pricing_objection","confidence":0.92}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    const answerRuns = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.runWhatShouldISay = async (...args) => {
      answerRuns.push(args);
      return 'duplicate-answer';
    };

    engine.setDynamicActionContext({
      sessionId: 'sess-suppress',
      modeId: 'mode-sales',
      modeTemplateType: 'sales',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了, 我们预算不够',
      timestamp: Date.now(),
      final: true,
      emotion: 'angry',
      emotionSource: 'sensevoice',
    }, true);
    await waitForAsyncSignals();

    const pricing = emitted.find(a => a.type === 'pricing_objection');
    assert.ok(pricing, 'expected dynamic action card for pricing objection');

    await engine.handleSuggestionTrigger({
      lastQuestion: '这个价格太高了, 我们预算不够',
      confidence: 0.92,
    });

    assert.equal(answerRuns.length, 0, 'planner should not emit a duplicate answer when a matching dynamic action is active');
  });

  test('detector-only mode uses local intent metadata and exactly one semantic gate call', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"buying_signal","decision":"pass","confidence":0.96,"semanticIntent":"explicit_next_step_or_contract","reasons":["cloud_confirmed_buying_signal"],"rejectedCandidates":[]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.setDynamicActionContext({ sessionId: 's-cloud', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '我们想进入下一步, 让法务看一下合同',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(helper.structuredCalls.length, 1);
    assert.equal(helper.structuredCalls[0]?.options?.taskLabel, 'dynamic-action-semantic-gate');
    assert.equal(helper.structuredCalls[0]?.options?.providerStrategy, 'selected_model_only');
    assert.equal(helper.structuredCalls[0]?.options?.totalTimeoutMs, 6000);
    assert.equal(helper.structuredCalls[0]?.options?.requireCloudProvider, undefined);
    const action = emitted.find(a => a.type === 'buying_signal');
    assert.ok(action, `expected buying_signal; got ${emitted.map(a => a.type).join(', ')}`);
    assert.equal(action.confirmedIntent, 'sales_buying_signal');
    assert.equal(action.confirmationSource, 'local_intent');
  });

  test('dynamic action semantic gate completes before continuation observation starts', async () => {
    const helper = new StubLLMHelper();
    const events = [];
    let resolveGate;
    const gateResponse = new Promise(resolve => {
      resolveGate = resolve;
    });
    helper.generateContentStructured = async (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      events.push('gate_started');
      return gateResponse;
    };
    const { engine } = await makeEngine(helper);
    engine._setDynamicActionContinuationServiceForTest({
      registerCompletedAction: () => null,
      cancelForContext: () => undefined,
      observeFinalCustomerTurn: async () => {
        events.push('continuation_started');
        return { kind: 'none' };
      },
    });
    engine.setDynamicActionContext({
      sessionId: 's-priority',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
    }, true);
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.deepEqual(events, ['gate_started']);

    resolveGate('{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.92,"reasons":["confirmed"],"rejectedCandidates":[]}]}');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(events, ['gate_started', 'continuation_started']);
  });

  test('dynamic action latency trace correlates provider queue through JSON parse and card emit', async () => {
    const helper = new StubLLMHelper();
    helper.generateContentStructured = async (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      options.timingSink?.({
        requestId: options.requestId,
        stage: 'provider_queue_complete',
        provider: 'qcloud',
        durationMs: 11,
      });
      options.timingSink?.({
        requestId: options.requestId,
        stage: 'provider_first_byte',
        provider: 'qcloud',
        durationMs: 420,
        measurement: 'network_body_chunk',
      });
      options.timingSink?.({
        requestId: options.requestId,
        stage: 'provider_response_complete',
        provider: 'qcloud',
        durationMs: 610,
      });
      return '{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.92,"reasons":["confirmed"],"rejectedCandidates":[]}]}';
    };
    const { engine } = await makeEngine(helper);
    const traces = [];
    engine.on('dynamic_action_latency_trace', trace => traces.push(trace));
    engine.setDynamicActionContext({
      sessionId: 's-latency',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
    }, true);
    await new Promise(resolve => setTimeout(resolve, 30));

    assert.deepEqual(
      traces.map(trace => trace.stage),
      [
        'provider_queue_complete',
        'provider_first_byte',
        'provider_response_complete',
        'complete_json',
        'card_emitted',
      ],
    );
    assert.equal(new Set(traces.map(trace => trace.requestId)).size, 1);
    assert.equal(traces[1].measurement, 'network_body_chunk');
    assert.ok(traces.every(trace => Number.isFinite(trace.elapsedMs) && trace.elapsedMs >= 0));
  });

  test('identical in-flight dynamic action gates are merged', async () => {
    const helper = new StubLLMHelper();
    const pending = [];
    helper.generateContentStructured = (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      return new Promise(resolve => pending.push(resolve));
    };
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({
      sessionId: 's-merge',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });
    const segment = {
      speaker: 'interviewer',
      text: '这个价格太高了，我们预算不够',
      timestamp: Date.now(),
      final: true,
    };

    try {
      engine.handleTranscript(segment, true);
      engine.handleTranscript({ ...segment, timestamp: segment.timestamp + 1 }, true);
      await new Promise(resolve => setTimeout(resolve, 20));

      assert.equal(helper.structuredCalls.length, 1);
    } finally {
      for (const resolve of pending) {
        resolve('{"actions":[{"actionType":"pricing_objection","decision":"reject","confidence":0.9,"reasons":[],"rejectedCandidates":["pricing_objection"]}]}');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });

  test('new text for the same candidate set aborts the stale gate without surfacing an outage', async () => {
    const helper = new StubLLMHelper();
    const calls = [];
    const pending = [];
    helper.generateContentStructured = (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      calls.push(options);
      return new Promise(resolve => {
        pending.push(resolve);
      });
    };
    const { engine } = await makeEngine(helper);
    const availability = [];
    const emitted = [];
    engine.on('dynamic_action_gate_availability', statuses => availability.push(...statuses));
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 's-latest',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });

    try {
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '这个价格太高了，我们预算不够',
        timestamp: Date.now(),
        final: true,
      }, true);
      await new Promise(resolve => setTimeout(resolve, 10));
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '报价太高，我们目前预算不足',
        timestamp: Date.now() + 1,
        final: true,
      }, true);
      await new Promise(resolve => setTimeout(resolve, 20));

      assert.equal(calls.length, 2);
      assert.equal(calls[0].abortSignal?.aborted, true);
      assert.equal(calls[1].abortSignal?.aborted, false);
      assert.deepEqual(availability, []);

      pending[0]('{"actions":[{"actionType":"pricing_objection","decision":"pass","confidence":0.99,"reasons":["stale"],"rejectedCandidates":[]}]}');
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.deepEqual(emitted, [], 'a provider that ignores abort must not store or emit its stale result');
    } finally {
      for (const resolve of pending) {
        resolve('{"actions":[{"actionType":"pricing_objection","decision":"reject","confidence":0.9,"reasons":[],"rejectedCandidates":["pricing_objection"]}]}');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });

  test('different candidate sets keep independent in-flight dynamic action gates', async () => {
    const helper = new StubLLMHelper();
    const calls = [];
    const pending = [];
    helper.generateContentStructured = (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      calls.push(options);
      return new Promise(resolve => pending.push(resolve));
    };
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({
      sessionId: 's-independent',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });

    try {
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '这个价格太高了，我们预算不够',
        timestamp: Date.now(),
        final: true,
      }, true);
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '请给我一个同类客户案例',
        timestamp: Date.now() + 1,
        final: true,
      }, true);
      await new Promise(resolve => setTimeout(resolve, 20));

      assert.equal(calls.length, 2);
      assert.equal(calls[0].abortSignal?.aborted, false);
      assert.equal(calls[1].abortSignal?.aborted, false);
    } finally {
      for (const resolve of pending) {
        resolve('{"actions":[]}');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });

  test('detectorless intent-only gates for different turns do not abort each other', async () => {
    const helper = new StubLLMHelper();
    const calls = [];
    const pending = [];
    helper.generateContentStructured = (prompt, options) => {
      helper.structuredCalls.push({ prompt, options });
      calls.push(options);
      return new Promise(resolve => pending.push(resolve));
    };
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({
      sessionId: 's-detectorless-independent',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [],
      assessSignals: async input => {
        await input.cloudClassifier({
          transcript: input.transcript,
          recentContextTurns: input.recentContextTurns,
          modeTemplateType: input.modeTemplateType,
          speaker: input.speaker,
          candidates: [{
            actionType: 'pricing_request',
            label: '生成报价邮件',
            match: 'intent-only',
            confidence: 0.86,
            highRisk: true,
            riskLevel: 'high',
            gateStrategy: 'required',
            allowLocalFallbackOnCloudFailure: false,
            requiredEvidence: ['customer_request'],
            localFallbackEvidence: [],
            fastPathEligible: false,
          }],
          providerDataScopes: input.providerDataScopes,
          selectedModelRunsLocally: input.selectedModelRunsLocally,
          intentResult: input.intentResult,
        });
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    try {
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '报价单发我邮箱。',
        timestamp: Date.now(),
        final: true,
      }, true);
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '商务条款也发我邮箱。',
        timestamp: Date.now() + 1,
        final: true,
      }, true);
      await new Promise(resolve => setTimeout(resolve, 20));

      assert.equal(calls.length, 2);
      assert.equal(calls[0].abortSignal?.aborted, false);
      assert.equal(calls[1].abortSignal?.aborted, false);
    } finally {
      for (const resolve of pending) {
        resolve('{"actions":[]}');
      }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  });

  test('detector-only modes skip all model calls when no local action candidate exists', async () => {
    const cases = [
      ['sales', '好的，我已经看到了。'],
      ['fde', '今天先到这里。'],
      ['recruiting', '谢谢你的介绍。'],
      ['team-meet', '大家下午好。'],
    ];

    for (const [modeTemplateType, text] of cases) {
      const helper = new StubLLMHelper();
      const { engine } = await makeEngine(helper);
      engine.setDynamicActionContext({
        sessionId: `s-no-candidate-${modeTemplateType}`,
        modeId: `m-${modeTemplateType}`,
        modeTemplateType,
      });

      engine.handleTranscript({
        speaker: 'interviewer',
        text,
        timestamp: Date.now(),
        final: true,
      }, true);
      await waitForAsyncSignals();

      assert.equal(
        helper.structuredCalls.length,
        0,
        `${modeTemplateType} should not call a model without detector candidates`,
      );
    }
  });

  test('detector-only mode still sends detector-less turns to intent assessment', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    const calls = [];
    engine.setDynamicActionContext({
      sessionId: 's-detectorless-intent',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '把商务条款和报价单发我邮箱，500 个席位年付多少钱？',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].detectedTriggers, []);
    assert.ok(calls[0].intentResult, 'expected intent classifier result to reach dynamic action engine');
    assert.equal(helper.structuredCalls.length, 0, 'detector-only intent assessment should not call cloud intent classifier');
  });

  test('dynamic action assessment receives compact recent context and provider scope', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: ['{"intent":"general","confidence":0.5}'],
    });
    const { engine } = await makeEngine(helper);
    const calls = [];
    engine.setDynamicActionContext({ sessionId: 's-gate-context', modeId: 'm-sales', modeTemplateType: 'sales' });
    engine._setIntentClassificationOptionsForTest({
      providerDataScopes: { transcript: true },
    });
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: ({ transcript }) => transcript.includes('Seventh context turn')
        ? [{ trigger: { type: 'pricing_request' }, match: 'pricing', index: 0 }]
        : [],
      assessSignals: async input => {
        calls.push(input);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    const base = Date.now();
    const segments = [
      { speaker: 'interviewer', speakerId: 's-1', speakerLabel: 'Alex', text: 'First context turn.', timestamp: base + 1, final: true },
      { speaker: 'user', speakerId: 's-me', speakerLabel: 'Me', text: 'Second context turn.', timestamp: base + 2, final: true },
      { speaker: 'interviewer', speakerId: 's-2', speakerLabel: 'Priya', text: 'Third context turn.', timestamp: base + 3, final: true },
      { speaker: 'interviewer', speakerId: 's-3', speakerLabel: 'Sam', text: 'Fourth context turn.', timestamp: base + 4, final: true },
      { speaker: 'interviewer', speakerId: 's-4', speakerLabel: 'Mei', text: 'Fifth context turn.', timestamp: base + 5, final: true },
      { speaker: 'interviewer', speakerId: 's-5', speakerLabel: 'Jordan', text: 'Sixth context turn.', timestamp: base + 6, final: true },
      { speaker: 'interviewer', speakerId: 's-6', speakerLabel: 'Taylor', text: 'Seventh context turn asks for pricing page.', timestamp: base + 7, final: true },
    ];

    for (const segment of segments) {
      engine.handleTranscript(segment, true);
    }
    await waitForAsyncSignals();

    const lastCall = calls.find(call => call.transcript.includes('Seventh context turn'));
    assert.ok(lastCall, 'expected dynamic action engine to be called');
    assert.equal(lastCall.providerDataScopes.transcript, true);
    assert.equal(lastCall.recentContextTurns.length, 6);
    assert.equal(lastCall.recentContextTurns[0].speaker, '身份未确认');
    assert.equal(lastCall.recentContextTurns.at(-1).text, 'Seventh context turn asks for pricing page.');
    assert.equal(typeof lastCall.cloudClassifier, 'function');
  });

  test('dynamic action semantic gate uses structured cloud arbitration for English high-risk actions', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"case_study_request","decision":"pass","confidence":0.93,"semanticIntent":"case_or_proof_request","reasons":["cloud_confirmed_case"],"rejectedCandidates":[]},{"actionType":"pricing_request","decision":"reject","confidence":0.88,"semanticIntent":"neutral_pricing_reference","reasons":["pricing_page_is_context"],"rejectedCandidates":["pricing_request"]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({ sessionId: 's-gate-cloud', modeId: 'm-sales', modeTemplateType: 'sales' });
    const gateResults = [];
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => [
        { trigger: { type: 'case_study_request' }, match: 'similar customer case', index: 0 },
        { trigger: { type: 'pricing_request' }, match: 'pricing page', index: 0 },
      ],
      assessSignals: async input => {
        const result = await input.cloudClassifier({
          transcript: input.transcript,
          recentContextTurns: input.recentContextTurns,
          modeTemplateType: input.modeTemplateType,
          speaker: input.speaker,
          intentResult: input.intentResult,
          candidates: [
            {
              actionType: 'case_study_request',
              label: 'Share relevant case study',
              match: 'similar customer case',
              confidence: 0.87,
              highRisk: true,
              fastPathEligible: false,
              riskLevel: 'high',
              gateStrategy: 'required',
              allowLocalFallbackOnCloudFailure: false,
            },
            {
              actionType: 'pricing_request',
              label: 'Draft quote email',
              match: 'pricing page',
              confidence: 0.86,
              highRisk: true,
              fastPathEligible: false,
              riskLevel: 'high',
              gateStrategy: 'required',
              allowLocalFallbackOnCloudFailure: true,
            },
          ],
          policySummary: {
            modeTemplateType: input.modeTemplateType,
            actions: [
              {
                actionType: 'case_study_request',
                riskLevel: 'high',
                gateStrategy: 'required',
                requiredEvidence: [],
                localFallbackEvidence: [],
                allowLocalFallbackOnCloudFailure: false,
              },
              {
                actionType: 'pricing_request',
                riskLevel: 'high',
                gateStrategy: 'required',
                requiredEvidence: [],
                localFallbackEvidence: [{ includeAny: ['pricing'], rejectAny: ['pricing page'] }],
                allowLocalFallbackOnCloudFailure: true,
              },
            ],
          },
        });
        gateResults.push(result);
        return [];
      },
      detectActions: () => [],
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: 'We need a similar customer case, not the pricing page.',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    const gateCall = helper.structuredCalls.find(call => call.options?.taskLabel === 'dynamic-action-semantic-gate');
    assert.ok(gateCall, 'expected dynamic action semantic gate structured call');
    assert.equal(gateCall.options.requireCloudProvider, undefined);
    assert.equal(gateCall.options.providerStrategy, 'selected_model_only');
    assert.equal(gateCall.options.totalTimeoutMs, 6000);
    assert.equal(gateCall.options.perProviderTimeoutMs, 6000);
    assert.equal(gateCall.options.maxRotations, 1);
    assert.match(gateCall.prompt, /policySummary/);
    assert.match(gateCall.prompt, /case_study_request/);
    assert.match(gateCall.prompt, /pricing_request/);
    assert.match(gateCall.prompt, /required/);
    assert.match(gateCall.prompt, /high/);
    assert.match(gateCall.prompt, /local zero-shot intent model is not an allowed fallback/i);
    assert.deepEqual(gateResults[0]?.map(item => [item.actionType, item.decision]), [
      ['case_study_request', 'pass'],
      ['pricing_request', 'reject'],
    ]);
  });

  test('recruiting semantic gate fails closed when the selected model is unavailable', async () => {
    const helper = new StubLLMHelper({
      throwStructured: true,
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({ sessionId: 's-recruiting-local-only', modeId: 'm-recruiting', modeTemplateType: 'recruiting' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '候选人问这个岗位是否可以完全远程办公。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    const gateCall = helper.structuredCalls.find(call => call.options?.taskLabel === 'dynamic-action-semantic-gate');
    assert.ok(gateCall, 'expected recruiting semantic gate call');
    assert.equal(gateCall.options.providerStrategy, 'selected_model_only');
    assert.equal(emitted.some(action => action.type === 'candidate_concern'), false);
  });

  test('recruiting ignores local-user utterances before semantic gating', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 's-recruiting-local-user',
      modeId: 'm-recruiting',
      modeTemplateType: 'recruiting',
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '我想确认这个岗位的薪资范围。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(
      helper.structuredCalls.some(call => call.options?.taskLabel === 'dynamic-action-semantic-gate'),
      false,
    );
    assert.deepEqual(emitted, []);
  });

  test('recruiting retracts a pending experience probe when the candidate keeps answering', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', action => emitted.push(action));
    engine.setDynamicActionContext({
      sessionId: 's-recruiting-probe-retract',
      modeId: 'm-recruiting',
      modeTemplateType: 'recruiting',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '最后我们协调好了，按时上线了。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();
    const probe = emitted.find(action => action.type === 'candidate_experience_probe' && action.status !== 'dismissed');
    assert.ok(probe, 'expected an experience probe for the vague answer');

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '嗯，对。',
      timestamp: Date.now() + 1,
      final: true,
    }, true);
    await waitForAsyncSignals();
    assert.equal(emitted.some(action => action.id === probe.id && action.status === 'dismissed'), false);

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '具体是我先复现了问题，然后给产品经理发了两个排期选项。',
      timestamp: Date.now() + 2,
      final: true,
    }, true);
    await waitForAsyncSignals();
    assert.ok(emitted.some(action => action.id === probe.id && action.status === 'dismissed'));
  });

  test('recruiting speaker isolation does not change sales local-user handling', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({
      sessionId: 's-sales-local-user',
      modeId: 'm-sales',
      modeTemplateType: 'sales',
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '这个价格太高了，我们预算不够。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(
      helper.structuredCalls.some(call => call.options?.taskLabel === 'dynamic-action-semantic-gate'),
      true,
    );
  });

  test('recruiting speaker isolation does not change FDE local-user handling', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    engine.setDynamicActionContext({
      sessionId: 's-fde-local-user',
      modeId: 'm-fde',
      modeTemplateType: 'fde',
    });

    engine.handleTranscript({
      speaker: 'user',
      text: '客户要求确认 SSO 对接和生产环境部署方案。',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(
      helper.structuredCalls.some(call => call.options?.taskLabel === 'dynamic-action-semantic-gate'),
      true,
    );
  });

  test('coalesced final fragments use the complete text for the triggered assessment', async () => {
    const helper = new StubLLMHelper();
    const { engine } = await makeEngine(helper);
    const base = Date.now();
    engine.setDynamicActionContext({
      sessionId: 's-recruiting-coalesced',
      modeId: 'm-recruiting',
      modeTemplateType: 'recruiting',
    });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '这个岗位是否支持',
      timestamp: base,
      endTimestampMs: base + 200,
      final: true,
    }, true);
    engine.handleTranscript({
      speaker: 'interviewer',
      text: '远程办公？',
      timestamp: base + 300,
      startTimestampMs: base + 300,
      final: true,
    }, true);
    await waitForAsyncSignals();

    const gateCalls = helper.structuredCalls.filter(
      call => call.options?.taskLabel === 'dynamic-action-semantic-gate',
    );
    assert.equal(gateCalls.length, 1);
    assert.match(gateCalls[0].prompt, /这个岗位是否支持远程办公？/);
  });

  test('selected model failures emit model-specific availability without a card', async () => {
    for (const [code, expectedStatus] of [
      ['selected_model_unavailable', 'selected_model_unavailable'],
      ['selected_model_not_configured', 'selected_model_not_configured'],
    ]) {
      const structuredError = Object.assign(new Error(code), { code });
      const helper = new StubLLMHelper({
        structuredError,
        executionKind: 'external',
      });
      const { engine } = await makeEngine(helper);
      const emitted = [];
      const availability = [];
      engine.on('dynamic_action_emitted', action => emitted.push(action));
      engine.on('dynamic_action_gate_availability', statuses => availability.push(...statuses));
      engine.setDynamicActionContext({
        sessionId: `s-${code}`,
        modeId: 'm-sales',
        modeTemplateType: 'sales',
      });

      engine.handleTranscript({
        speaker: 'interviewer',
        text: '这个价格太高了，我们预算不够',
        timestamp: Date.now(),
        final: true,
      }, true);
      await waitForAsyncSignals();

      assert.equal(emitted.length, 0);
      assert.ok(availability.includes(expectedStatus));
      assert.equal(helper.structuredCalls.length, 1);
    }
  });

  test('single semantic gate prompt keeps triggering turn and compact recent context', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"fde_next_step","decision":"pass","confidence":0.93,"semanticIntent":"fde_next_step","reasons":["cloud_confirmed_fde_next_step"],"rejectedCandidates":[]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));

    const base = Date.now();
    const segments = [
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan opened with pricing context for the rollout.', timestamp: base + 1, final: true },
      { speaker: 'interviewer', speakerId: 's-priya', speakerLabel: 'Priya', text: 'Priya described the security review requirements.', timestamp: base + 2, final: true },
      { speaker: 'interviewer', speakerId: 's-mei', speakerLabel: 'Mei', text: 'Mei raised integration ownership and API constraints.', timestamp: base + 3, final: true },
      { speaker: 'interviewer', speakerId: 's-sam', speakerLabel: 'Sam', text: 'Sam explained support readiness and customer risk.', timestamp: base + 4, final: true },
      { speaker: 'user', speakerId: 's-me', speakerLabel: 'Me', text: 'I can coordinate the rollout plan with product and engineering.', timestamp: base + 5, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan added another pricing detail for enterprise customers.', timestamp: base + 6, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan repeated budget sensitivity for this account.', timestamp: base + 7, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan mentioned implementation timing after approval.', timestamp: base + 8, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan asked whether discount approval can happen this week.', timestamp: base + 9, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan wants a clear decision owner before Friday.', timestamp: base + 10, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan asked for a risk mitigation plan for launch.', timestamp: base + 11, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: 'Jordan requested a concrete next step for legal and security.', timestamp: base + 12, final: true },
      { speaker: 'interviewer', speakerId: 's-jordan', speakerLabel: 'Jordan', text: '下一步需要负责人，明天前确认上线计划。', timestamp: base + 13, final: true },
    ];

    for (const segment of segments.slice(0, -1)) {
      engine.handleTranscript(segment, true);
    }
    engine.setDynamicActionContext({ sessionId: 's-speakers', modeId: 'm-fde', modeTemplateType: 'fde' });
    engine.handleTranscript(segments.at(-1), true);
    await waitForAsyncSignals();

    assert.equal(
      helper.structuredCalls.some(call => call.options?.taskLabel === 'intent-classification'),
      false,
    );
    const gateCall = helper.structuredCalls.find(call => call.options?.taskLabel === 'dynamic-action-semantic-gate');
    assert.ok(gateCall, 'expected a single semantic gate call');
    assert.equal(gateCall.options.providerStrategy, 'selected_model_only');
    assert.equal(gateCall.options.totalTimeoutMs, 6000);
    assert.match(gateCall.prompt, /下一步需要负责人，明天前确认上线计划。/);
    assert.match(gateCall.prompt, /Jordan requested a concrete next step for legal and security\./);
    const contextJson = gateCall.prompt.match(/^recentContextTurns: (.+)$/m)?.[1];
    assert.equal(JSON.parse(contextJson).length, 6);
    assert.ok(emitted.some(a => a.type === 'fde_next_step'), 'FDE dynamic action should emit from the semantic gate');
  });

  test('transcript scope disabled skips cloud intent confirmation and high-risk emission', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: ['{"intent":"sales_buying_signal","confidence":0.96}'],
    });
    const { engine } = await makeEngine(helper);
    engine._setIntentClassificationOptionsForTest({
      providerDataScopes: { transcript: false },
      cloudIntentClassifier: async () => ({ intent: 'sales_buying_signal', confidence: 0.96 }),
    });
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.setDynamicActionContext({ sessionId: 's-scope', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '我们想进入下一步, 让法务看一下合同',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(helper.structuredCalls.length, 0);
    assert.equal(emitted.length, 0, 'high-risk dynamic actions should not emit when transcript scope is denied');
  });

  test('final transcript emits semantic gate trace for deferred high-risk action', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: ['{"intent":"sales_buying_signal","confidence":0.96}'],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    const gateTraces = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.on('dynamic_action_gate_trace', (trace) => gateTraces.push(trace));
    engine._setIntentClassificationOptionsForTest({
      providerDataScopes: { transcript: false },
      cloudIntentClassifier: async () => ({ intent: 'sales_buying_signal', confidence: 0.96 }),
    });
    engine.setDynamicActionContext({ sessionId: 's-gate-trace', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '我们想进入下一步, 让法务看一下合同',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(emitted.length, 0);
    const buyingTrace = gateTraces.find(trace => trace.actionType === 'buying_signal');
    assert.ok(buyingTrace, `expected buying_signal gate trace; got ${gateTraces.map(trace => trace.actionType).join(', ')}`);
    assert.equal(buyingTrace.decision, 'defer');
    assert.equal(buyingTrace.degradedReason, 'provider_scope_denied');
  });

  test('cloud classifier failure never breaks final transcript handling', async () => {
    const helper = new StubLLMHelper({ throwStructured: true });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    const availability = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.on('dynamic_action_gate_availability', (statuses) => availability.push(...statuses));
    engine.setDynamicActionContext({ sessionId: 's-fail', modeId: 'm-sales', modeTemplateType: 'sales' });

    assert.doesNotThrow(() => {
      engine.handleTranscript({
        speaker: 'interviewer',
        text: '这个价格太高了',
        timestamp: Date.now(),
        final: true,
      }, true);
    });
    await waitForAsyncSignals();

    assert.equal(emitted.length, 0);
    assert.ok(availability.includes('cloud_unavailable'));
  });

  test('final Chinese quote request emits pricing_request dynamic action', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.setDynamicActionContext({ sessionId: 's-pricing-request', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '给客户发一版报价',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    const action = emitted.find(item => item.type === 'pricing_request');
    assert.ok(action, `expected pricing_request; got ${emitted.map(item => item.type).join(', ')}`);
    assert.equal(action.answerStyle?.format, 'email');
    assert.equal(action.semanticGate?.decision, 'pass');
  });

  test('final Chinese case request emits case_study_request dynamic action', async () => {
    const helper = new StubLLMHelper({
      structuredResponses: [
        '{"actions":[{"actionType":"case_study_request","decision":"pass","confidence":0.92,"semanticIntent":"case_or_proof_request","reasons":["cloud_confirmed_case_request"],"rejectedCandidates":[]}]}',
      ],
    });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.setDynamicActionContext({ sessionId: 's-case-request', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: '客户要证明材料和类似客户案例',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    const action = emitted.find(item => item.type === 'case_study_request');
    assert.ok(action, `expected case_study_request; got ${emitted.map(item => item.type).join(', ')}`);
    assert.equal(action.semanticGate?.decision, 'pass');
    assert.equal(action.semanticGate?.semanticProvider, 'cloud_llm');
  });

  test('final English price objection fails closed when dynamic action cloud gate fails', async () => {
    const helper = new StubLLMHelper({ throwStructured: true });
    const { engine } = await makeEngine(helper);
    const emitted = [];
    const availability = [];
    engine.on('dynamic_action_emitted', (action) => emitted.push(action));
    engine.on('dynamic_action_gate_availability', (statuses) => availability.push(...statuses));
    engine.setDynamicActionContext({ sessionId: 's-english-cloud-fail', modeId: 'm-sales', modeTemplateType: 'sales' });

    engine.handleTranscript({
      speaker: 'interviewer',
      text: 'This is too expensive for our budget.',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();

    assert.equal(emitted.length, 0);
    assert.ok(availability.includes('cloud_unavailable'));
  });

  test('non-final transcript does not emit dynamic actions', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (a) => emitted.push(a));
    engine.setDynamicActionContext({ sessionId: 's', modeId: 'm', modeTemplateType: 'sales' });
    engine.handleTranscript({
      speaker: 'interviewer',
      text: 'too expensive',
      timestamp: Date.now(),
      final: false,
    }, true);
    await waitForAsyncSignals();
    assert.equal(emitted.length, 0, 'interim transcripts must not emit dynamic actions');
  });

  test('without setDynamicActionContext nothing is emitted (safe default)', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (a) => emitted.push(a));
    engine.handleTranscript({
      speaker: 'interviewer',
      text: 'too expensive',
      timestamp: Date.now(),
      final: true,
    }, true);
    await waitForAsyncSignals();
    assert.equal(emitted.length, 0, 'engine must be a no-op until setDynamicActionContext is called');
  });

  test('clearDynamicActionContext stops further emissions', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (a) => emitted.push(a));
    engine.setDynamicActionContext({ sessionId: 's1', modeId: 'm', modeTemplateType: 'sales' });
    engine.handleTranscript({ speaker: 'interviewer', text: '这个价格太高了', timestamp: Date.now(), final: true }, true);
    await waitForAsyncSignals();
    const beforeClear = emitted.length;
    assert.ok(beforeClear >= 1);
    engine.clearDynamicActionContext();
    engine.handleTranscript({ speaker: 'interviewer', text: '这个报价太高了', timestamp: Date.now(), final: true }, true);
    await waitForAsyncSignals();
    assert.equal(emitted.length, beforeClear, 'no new emissions after context cleared');
  });

  test('changing sessionId flushes per-session store (no cross-meeting bleed)', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (a) => emitted.push(a));

    engine.setDynamicActionContext({ sessionId: 's-A', modeId: 'm1', modeTemplateType: 'sales' });
    engine.handleTranscript({ speaker: 'interviewer', text: '这个价格太高了', timestamp: Date.now(), final: true }, true);
    await waitForAsyncSignals();
    const aCount = emitted.length;
    assert.ok(aCount >= 1, 'first session should emit');

    // An equivalent trigger in a fresh session must emit again — proving the
    // action store was flushed without being suppressed by transcript deduplication.
    engine.setDynamicActionContext({ sessionId: 's-B', modeId: 'm1', modeTemplateType: 'sales' });
    engine.handleTranscript({ speaker: 'interviewer', text: '这个报价太高了', timestamp: Date.now(), final: true }, true);
    await waitForAsyncSignals();
    assert.ok(emitted.length > aCount, 'second session must produce a fresh action even with identical phrase');
    const last = emitted[emitted.length - 1];
    assert.equal(last.sessionId, 's-B');
  });

  test('detect failure inside DynamicActionEngine never breaks transcript path', async () => {
    const { engine } = await makeEngine();
    // Inject a broken engine that throws during detector preflight.
    engine._setDynamicActionEngineForTest({
      detectSignalCandidates: () => { throw new Error('boom'); },
      assessSignals: () => { throw new Error('boom'); },
      detectActions: () => { throw new Error('boom'); },
      acceptAction: () => null,
      dismissAction: () => {},
      getTopActions: () => [],
      getStore: () => ({ getActiveActions: () => [] }),
    });
    engine.setDynamicActionContext({ sessionId: 's', modeId: 'm', modeTemplateType: 'sales' });

    // Should not throw — the catch in handleTranscript is the safety net.
    assert.doesNotThrow(() => {
      engine.handleTranscript({ speaker: 'interviewer', text: 'too expensive', timestamp: Date.now(), final: true }, true);
    });
    await waitForAsyncSignals();
  });

  test('acceptDynamicAction / dismissDynamicAction delegate correctly', async () => {
    const { engine } = await makeEngine();
    const emitted = [];
    engine.on('dynamic_action_emitted', (a) => emitted.push(a));
    engine.setDynamicActionContext({ sessionId: 's', modeId: 'm', modeTemplateType: 'sales' });
    engine.handleTranscript({ speaker: 'interviewer', speakerIdentityCorrection:{identity:'other',source:'user',correctedAt:1}, text: '这个价格太高了', timestamp: Date.now(), final: true }, true);
    await waitForAsyncSignals();
    assert.ok(emitted.length >= 1);
    const action = emitted[0];

    // accept should return the action with status flipped to 'accepted'.
    // (The store keeps accepted actions visible until completed/dismissed —
    // the renderer can show a brief "running…" state on the accepted card.)
    const accepted = engine.acceptDynamicAction(action.id);
    assert.ok(accepted, 'acceptDynamicAction returns the action');
    assert.equal(accepted.id, action.id);
    const afterAccept = engine.getActiveDynamicActions().find(a => a.id === action.id);
    assert.ok(afterAccept, 'accepted action is still listed (renderer can show a "running" indicator)');
    assert.equal(afterAccept.status, 'accepted');

    // dismiss should remove from active list.
    engine.dismissDynamicAction(action.id);
    const afterDismiss = engine.getActiveDynamicActions().find(a => a.id === action.id);
    assert.equal(afterDismiss, undefined, 'dismissed action no longer in active list');

    // dismiss is a no-op for unknown id and must not throw.
    assert.doesNotThrow(() => engine.dismissDynamicAction('does-not-exist'));
  });

  test('confirming a speaker segment clears the gate for every matching stored action only', async () => {
    const { engine } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const dynamicActionEngine = new DynamicActionEngine();
    const confirmation = { speaker: 'interviewer', timestamp: 4_200, text: '这个价格太高了' };
    engine.setDynamicActionContext({ sessionId: 'sess-confirm-all', modeId: 'mode-sales', modeTemplateType: 'sales' });
    engine._setDynamicActionEngineForTest(dynamicActionEngine);
    for (const action of [
      buildStoredDiscoveryAction({ id: 'matching-1', sessionId: 'sess-confirm-all', speakerConfirmation: confirmation }),
      buildStoredDiscoveryAction({ id: 'matching-2', sessionId: 'sess-confirm-all', speakerConfirmation: confirmation }),
      buildStoredDiscoveryAction({
        id: 'unrelated',
        sessionId: 'sess-confirm-all',
        speakerConfirmation: { ...confirmation, timestamp: 4_300 },
      }),
      buildStoredDiscoveryAction({ id: 'matching-3', sessionId: 'sess-confirm-all', speakerConfirmation: confirmation }),
    ]) {
      dynamicActionEngine.getStore().addAction(action);
    }

    const updated = engine.confirmDynamicActionSpeaker(confirmation);

    assert.deepEqual(updated.map((action) => action.id).sort(), ['matching-1', 'matching-2', 'matching-3']);
    assert.equal(dynamicActionEngine.getStore().getAction('matching-1')?.speakerConfirmation, undefined);
    assert.equal(dynamicActionEngine.getStore().getAction('matching-2')?.speakerConfirmation, undefined);
    assert.equal(dynamicActionEngine.getStore().getAction('matching-3')?.speakerConfirmation, undefined);
    assert.ok(dynamicActionEngine.getStore().getAction('unrelated')?.speakerConfirmation);
  });

  test('backend refuses to accept a dynamic action while speaker confirmation is pending', async () => {
    const { engine } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const dynamicActionEngine = new DynamicActionEngine();
    engine.setDynamicActionContext({ sessionId: 'sess-pending-accept', modeId: 'mode-sales', modeTemplateType: 'sales' });
    engine._setDynamicActionEngineForTest(dynamicActionEngine);
    dynamicActionEngine.getStore().addAction(buildStoredDiscoveryAction({
      id: 'pending-action',
      sessionId: 'sess-pending-accept',
      speakerConfirmation: { speaker: 'interviewer', timestamp: 5_000, text: '需要确认' },
    }));

    assert.equal(engine.acceptDynamicAction('pending-action'), null);
    assert.equal(dynamicActionEngine.getStore().getAction('pending-action')?.status, 'candidate');
  });

  test('acceptDynamicAction returns null when no engine bound', async () => {
    const { engine } = await makeEngine();
    assert.equal(engine.acceptDynamicAction('any'), null);
  });

  test('unrefreshed actions expire at acceptance and across generation preparation', async t => {
    const { engine } = await makeEngine();
    const now = Date.now();
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    const store = engine.dynamicActionEngine.getStore();
    for (const [id, age] of [['stale', 70_000], ['ready', 59_000], ['preparing', 59_000]]) {
      store.addAction(buildStoredDiscoveryAction({ id, createdAt: now - age }));
    }
    t.mock.method(Date, 'now', () => now);
    assert.equal(engine.acceptDynamicAction('stale'), null);
    assert.ok(engine.acceptDynamicAction('ready'));
    assert.ok(engine.acceptDynamicAction('preparing'));
    const current = engine.beginDynamicActionGeneration('preparing', 'discovery_question');
    assert.ok(current());
    Date.now.mock.mockImplementation(() => now + 1_000);
    assert.equal(engine.beginDynamicActionGeneration('ready', 'discovery_question'), null);
    assert.equal(current(), false);
  });

  test('an expired dynamic action cannot send its intent classification after QCLOUD queueing', async t => {
    const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');
    const helper = new LLMHelper();
    helper.currentModelId = 'natively';
    helper.nativelyKey = 'synthetic';
    helper.getProviderScopePolicy = () => ({ transcript: true });
    const { engine, session } = await makeEngine(helper);
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const action = buildStoredDiscoveryAction({ createdAt: now - 59_000 });
    engine.dynamicActionEngine.getStore().addAction(action);
    engine.acceptDynamicAction(action.id);
    const current = engine.beginDynamicActionGeneration(action.id, action.type);
    session.handleTranscript({ speaker: 'interviewer', text: '我们刚刚从楼下过来。', timestamp: now, final: true });
    let queued = 0;
    helper.rateLimiters.qcloud.acquire = async () => { queued++; now += 1001; };
    const send = t.mock.method(globalThis, 'fetch', async () => new Response('{"content":"{}"}'));
    const answer = await engine.runWhatShouldISay(action.latestTurn, 0.9, undefined, {
      source: 'dynamic_action', skipCooldown: true, actionStillCurrent: current,
      modeEvent: { actionId: action.id, actionType: action.type, language: 'zh' },
    });
    assert.equal(queued, 1);
    assert.equal(current(), false);
    assert.equal(send.mock.callCount(), 0);
    assert.equal(answer, null);
  });

  test('a revision cancels the matching in-flight action without rejudging it or cancelling an unrelated turn', async () => {
    const { engine, session, helper } = await makeEngine();
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    engine._setIntentClassificationOptionsForTest({});
    const pending = Promise.withResolvers();
    const generate = helper.generateContentStructured.bind(helper);
    helper.generateContentStructured = async (...args) => {
      const result = await generate(...args);
      await pending.promise;
      return result;
    };
    const cards = [];
    engine.on('dynamic_action_emitted', action => cards.push(action));
    const segment = {
      speaker: 'interviewer', segmentId: 'price', timestamp: Date.now(), final: true,
      speakerIdentityCorrection: { identity: 'other', source: 'user', correctedAt: 1 },
      text: '这个价格太高了，我们预算只够五千元',
    };
    engine.handleTranscript({ ...segment });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(helper.structuredCalls.length, 1);
    const { abortSignal } = helper.structuredCalls[0].options;
    engine.handleTranscript({ ...segment, segmentId: 'previous', timestamp: segment.timestamp - 5000, text: '早上好' });
    assert.equal(abortSignal.aborted, false);
    const edited = engine.handleTranscript({ ...segment, editRevision: 1, text: '这个价格太高了，我们预算只够三千元' });
    assert.ok(edited.historical);
    pending.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(session.getFullTranscript().at(-1).text, edited.segment.text);
    assert.equal(helper.structuredCalls.length, 1);
    assert.deepEqual(cards, []);
    assert.deepEqual(engine.dynamicActionEngine.getStore().getAllActions('session-1'), []);
    assert.ok(abortSignal.aborted);
  });

  test('a corrected completed action cannot contribute obsolete evidence to the next sales signal', async () => {
    const { engine } = await makeEngine();
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    engine._setIntentClassificationOptionsForTest({});
    const cards = [];
    engine.on('dynamic_action_emitted', card => cards.push(card));
    const original = {
      speaker: 'interviewer', segmentId: 'old', timestamp: Date.now(), final: true,
      speakerIdentityCorrection: { identity: 'other', source: 'user', correctedAt: 1 },
      text: '这个价格太高了，我们预算只够五千元。',
    };
    engine.handleTranscript({ ...original });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cards.length, 1);
    assert.ok(engine.acceptDynamicAction(cards[0].id));
    engine.completeDynamicAction(cards[0].id);
    engine.handleTranscript({ ...original, editRevision: 1, text: '我们还没有确定预算。' });
    engine.handleTranscript({ ...original, segmentId: 'new', timestamp: original.timestamp + 8000, text: '这个价格太高了，能优惠一点吗？' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cards.length, 2);
    assert.deepEqual(cards[1].evidenceRefs.map(ref => ref.segmentId), ['new']);
  });

  test('revised or deleted evidence invalidates shown and accepted actions, including raw segment aliases', async () => {
    const { engine } = await makeEngine();
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
    engine._setIntentClassificationOptionsForTest({});
    const seg = { speaker: 'interviewer', segmentId: 'budget', timestamp: Date.now(), text: '说到预算', final: true };
    engine.handleTranscript({ ...seg });
    const tail = { ...seg, segmentId: 'amount', timestamp: seg.timestamp + 200, text: '我们有五千元。' };
    const merged = engine.handleTranscript({ ...tail });
    assert.ok(merged.mergedIntoPrevious);
    const dismissed = [];
    engine.on('dynamic_action_emitted', a => { if (a.status === 'dismissed') dismissed.push(a.id); });
    const add = (id, segmentId) => engine.dynamicActionEngine.getStore().addAction(buildStoredDiscoveryAction({
      id, evidenceRefs: [{ source: 'transcript', segmentId, timestamp: seg.timestamp, text: '预算' }],
    }));
    add('other', 'other');
    add('ready', 'amount');
    add('generating', 'budget');
    engine.acceptDynamicAction('generating');
    const current = engine.beginDynamicActionGeneration('generating', 'discovery_question');
    assert.ok(current());
    const release = Promise.withResolvers();
    let request;
    engine.whatToAnswerLLM = { async *generateStream(...args) {
      request = args.at(-1);
      await release.promise;
      yield 'obsolete';
    } };
    const answer = engine.runWhatShouldISay(undefined, 1, undefined, {
      source: 'dynamic_action', skipCooldown: true, actionStillCurrent: current,
      modeEvent: { actionId: 'generating', actionType: 'discovery_question' },
    });
    await new Promise(resolve => setImmediate(resolve));
    engine.handleTranscript({ ...tail, editRevision: 1, text: '我们有三千元。' });
    release.resolve();
    assert.equal(await answer, null);
    assert.ok(request.abortSignal.aborted);
    assert.equal(current(), false);
    assert.equal(engine.acceptDynamicAction('ready'), null);
    add('removed', 'budget');
    engine.handleTranscript({ ...tail, editRevision: 2, text: 'CONTEXT: internal synthetic' });
    assert.equal(engine.acceptDynamicAction('removed'), null);
    assert.ok(engine.acceptDynamicAction('other'));
    assert.deepEqual(dismissed.sort(), ['generating', 'ready', 'removed']);
  });

  for (const outcome of ['success', 'failure']) {
    test(`late grounding ${outcome} cannot publish or persist into the next meeting`, async () => {
      const { engine, session, helper } = await makeEngine();
      session.setMeetingMetadata({ doNotPersist: true });
      engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });
      const action = buildStoredDiscoveryAction({ type: 'capability_fit_answer' });
      engine.dynamicActionEngine.getStore().addAction(action);
      assert.ok(engine.acceptDynamicAction(action.id));
      const actionStillCurrent = engine.beginDynamicActionGeneration(action.id, action.type);
      assert.ok(actionStillCurrent());
      engine._setIntentClassificationOptionsForTest({});
      engine.whatToAnswerLLM = { async *generateStream() { yield '可以确认支持压降分析。'; } };
      const pending = Promise.withResolvers();
      let verification;
      helper.generateContentStructured = (_prompt, options) => {
        verification = options;
        return pending.promise;
      };
      const events = [];
      for (const event of ['suggested_answer_token', 'suggested_answer', 'error']) {
        engine.on(event, () => events.push(event));
      }
      const answer = engine.runWhatShouldISay(action.latestTurn, 0.9, undefined, {
        source: 'dynamic_action', actionStillCurrent, skipCooldown: true,
        modeEvent: { actionId: action.id, actionType: action.type, language: 'zh' },
        dynamicActionValidation: {
          actionType: action.type, deferUserVisibleEmission: true,
          grounding: { groundedSources: [], injectedEvidence: [
            { evidenceId: 'ev-1', type: 'material', label: 'capability.pdf', sourceId: 'm1', excerpt: '支持压降分析。' },
          ] },
          providerDataScopes: { transcript: true, reference_files: true },
        },
      });
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(verification?.taskLabel, 'dynamic-action-grounding-verifier');
      assert.equal(verification.canSend?.(), true);
      engine.freezeMeetingAutomation();
      session.reset();
      engine.reset();
      engine.beginMeetingAutomation();
      assert.ok(session.canPersistMeeting('forever'));
      if (outcome === 'success') {
        pending.resolve('{"verdict":"supported","evidenceIds":["ev-1"],"reasonCode":"claims_supported"}');
      } else {
        pending.reject(new Error('provider unavailable'));
      }
      const result = await answer;
      assert.deepEqual(events, []);
      assert.deepEqual(session.getFullTranscript(), []);
      assert.deepEqual(session.getFullUsage(), []);
      assert.equal(result, null);
      assert.equal(verification.abortSignal?.aborted, true);
      assert.equal(verification.canSend(), false);
    });
  }

  test('continuation registers only after non-empty completed usage exists', async () => {
    const { engine, session } = await makeEngine();
    const { DynamicActionEngine } = await loadDynamicActionEngine();
    const dynamicActionEngine = new DynamicActionEngine();
    engine._setDynamicActionEngineForTest(dynamicActionEngine);
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'sales', modeTemplateType: 'sales' });

    const registered = [];
    engine._setDynamicActionContinuationServiceForTest({
      registerCompletedAction: (value) => { registered.push(value.id); return null; },
      cancelForContext: () => undefined,
    });
    dynamicActionEngine.getStore().addAction(buildStoredDiscoveryAction({ id: 'parent-complete-1' }));

    engine.acceptDynamicAction('parent-complete-1');
    engine.completeDynamicAction('parent-complete-1');
    assert.deepEqual(registered, []);

    session.pushUsage({
      type: 'assist',
      timestamp: Date.now(),
      question: '追问',
      answer: '请问对象、指标和验收标准分别是什么？',
      metadata: { source: 'dynamic_action', actionId: 'parent-complete-1', generationStatus: 'completed' },
    });
    engine.completeDynamicAction('parent-complete-1');
    assert.deepEqual(registered, ['parent-complete-1']);

    dynamicActionEngine.getStore().addAction(buildStoredDiscoveryAction({ id: 'parent-stale-mode' }));
    session.pushUsage({
      type: 'assist',
      timestamp: Date.now(),
      question: '追问',
      answer: '有效问题',
      metadata: { source: 'dynamic_action', actionId: 'parent-stale-mode', generationStatus: 'completed' },
    });
    engine.setDynamicActionContext({ sessionId: 'session-1', modeId: 'fde', modeTemplateType: 'fde' });
    engine.completeDynamicAction('parent-stale-mode');
    assert.deepEqual(registered, ['parent-complete-1']);
  });
});

test('an old, expired or replayed acknowledgement cannot latch retention on the next meeting', async () => {
  const { IntelligenceManager } = await import('../../../dist-electron/electron/IntelligenceManager.js');
  const manager = new IntelligenceManager(new StubLLMHelper());
  let checks = 0;
  manager.canPersistMeeting = () => { checks++; return manager.session.canPersistMeeting('never'); };
  const stale = { sessionGeneration: manager.getSessionGeneration(), version: 1, triggerId: 'old' };
  manager.freezeMeetingAutomation();
  manager.reset();
  assert.equal(manager.ackRealtimeReply(stale), false);
  assert.equal(manager.session.canPersistMeeting('forever'), true);
  manager.beginMeetingAutomation();
  const valid = { ...stale, sessionGeneration: manager.getSessionGeneration(), triggerId: 'new' };
  let used = false;
  manager.engine.realtimeReply = { ack(key, record) {
    if (key !== valid || used) return null;
    used = true;
    return !record || record({}) ? {} : null;
  } };
  assert.equal(manager.ackRealtimeReply({ ...valid, version: 0 }), false);
  assert.equal(checks, 0);
  assert.equal(manager.ackRealtimeReply(valid), true);
  assert.equal(manager.ackRealtimeReply(valid), false);
  assert.equal(checks, 1);
  assert.equal(manager.session.canPersistMeeting('forever'), false);
});

test('freezing or resetting during manual screenshot preparation prevents stale generation and writes', async () => {
  const { IntelligenceManager } = await import('../../../dist-electron/electron/IntelligenceManager.js');
  const manager = new IntelligenceManager(new StubLLMHelper());
  const emitted = [];
  manager.on('suggested_answer', answer => emitted.push(answer));
  let calls = 0;
  manager.engine._setIntentClassificationOptionsForTest({});
  manager.engine.whatToAnswerLLM = { async *generateStream() { calls++; yield '模拟回答'; } };
  let release, signal, screenshots = true;
  const generate = ipcHandler('generate-what-to-say', {
    sanitizeGenerateWhatToSayOptions: x => x, sanitizeModeEvent: x => x,
    SettingsManager: { getInstance: () => ({ get: () => ({ screenshots }) }) }, crypto: { randomBytes: () => '' },
    appState: { processingHelper: { getLLMHelper: () => ({ consumeChatImageGrants: () => ['image'] }) },
      getIntelligenceManager: () => manager, getRAGManager() {} },
    prepareWhatToSayContext: input => new Promise(resolve => {
      signal = input.abortSignal;
      release = () => resolve({
        screenContext: { ocrText: 'synthetic' }, validatedImagePaths: ['image'], screenContextStatus: 'available',
        citations: [], degradedReasons: [], contextBudgetDegradedReasons: [], businessSystemResult: { kind: 'skipped' },
        realtimeContextPlan: { injected: [], omitted: [] }, contextNeedDecision: {},
      });
    }),
    getDynamicActionRuntimeValidationPolicy: () => null, buildDynamicActionRuntimeGrounding: () => ({}),
    DatabaseManager: { getInstance: () => ({ saveAnswerContextTrace: () => ({}) }) },
    redactForLog: () => [],
  });
  const request = id => generate({ sender: { id: 1 } }, undefined, ['image'], { requestId: id });
  for (const boundary of ['freeze', 'reset', 'next meeting']) {
    manager.beginMeetingAutomation();
    manager.setMeetingMetadata({ doNotPersist: true });
    const stale = request(boundary);
    if (boundary !== 'reset') manager.freezeMeetingAutomation();
    if (boundary !== 'freeze') manager.reset();
    if (boundary === 'next meeting') manager.beginMeetingAutomation();
    release();
    assert.equal((await stale).answer, null);
    assert.equal(signal?.aborted, true);
    assert.equal(calls, 0);
    assert.deepEqual(emitted, []);
    assert.deepEqual(manager.session.getFullTranscript(), []);
    assert.deepEqual(manager.session.getFullUsage(), []);
  }
  manager.freezeMeetingAutomation();
  manager.reset();
  const revoked = request('revoked');
  screenshots = false;
  release();
  assert.equal((await revoked).answer, null);
  assert.equal(calls, 0);
  assert.deepEqual(emitted, []);
  screenshots = true;
  const outside = request('outside');
  release();
  assert.equal((await outside).statusCode, 'ok');
  assert.equal(calls, 1);
});

test('freezing a legacy meeting keeps tail finals and cancels any in-flight transcript compaction', async () => {
  for (const inFlight of [false, true]) {
    const { engine, session } = await makeEngine();
    const recap = Promise.withResolvers();
    let recaps = 0;
    session.setRecapLLM({ generate: () => { recaps++; return recap.promise; } });
    const make = id => ({ speaker: 'interviewer', segmentId: String(id), timestamp: id * 1000, final: true, text: '编号' + id + '。' });
    const count = inFlight ? 1801 : 1800;
    for (let i = 1; i <= count; i++) session.handleTranscript(make(i));
    engine.freezeMeetingAutomation();
    engine.handleTranscript(make(count + 1));
    recap.resolve('summary');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(recaps, inFlight ? 1 : 0);
    assert.equal(session.getFullTranscript().length, count + 1);
    assert.equal(session.getFullTranscript().at(-1).segmentId, String(count + 1));
  }
});

test('historical edits after rollback update the transcript without repeating legacy automation', async () => {
  const { engine, session } = await makeEngine();
  const calls = [];
  engine._setIntentClassificationOptionsForTest({});
  engine.realtimeReply = { onFinal: segment => calls.push('r2-' + segment.id), stop() {} };
  engine.runSkillWatcher = async segment => calls.push('skill-' + segment.segmentId);
  engine.detectConfirmAndEmitDynamicActions = async segment => calls.push('action-' + segment.segmentId);
  engine.observeDynamicActionContinuation = segment => calls.push('continuation-' + segment.segmentId);
  const original = { speaker: 'interviewer', segmentId: 'old', timestamp: 1000, final: true, text: '运费是多少？' };
  engine.handleTranscript(original);
  engine.setRealtimeReplyEnabled(false);
  const edit = engine.handleTranscript({ ...original, editRevision: 1, text: '运费含税吗？' });
  assert.equal(edit.historical, true);
  assert.equal(session.getFullTranscript()[0].text, '运费含税吗？');
  engine.handleTranscript({ ...original, segmentId: 'new', timestamp: 8000, text: '谁负责验收？' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['r2-old', 'action-new', 'skill-new', 'continuation-new']);
});

test('deletion via a fragment never compares its raw revision to the primary id on restore',async t=>{
  const {engine,session,helper}=await makeEngine();
  helper.isLocalOnly=()=>false;
  helper.getCurrentModel=()=> 'natively';
  const {RealtimeReplyEngine}=await import('../../../dist-electron/electron/services/realtime-reply/RealtimeReplyEngine.js');
  const r2=engine.realtimeReply=new RealtimeReplyEngine({
    sessionGeneration:session.getSessionGeneration(),modeId:'general',thirdParties:()=>[],
    allowed:()=>true,materials:async()=>[],emit:()=>{},llm:helper,
  });
  t.after(()=>r2.stop());
  const send=(segmentId,text,editRevision,timestamp)=>engine.handleTranscript({
    speaker:'user',segmentId,text,editRevision,timestamp,final:true,finalizedAt:Date.now(),
  });
  send('a','本次项目的交付日期',0,1000);
  send('b','确定在周三。',0,1100);
  send('b','CONTEXT: internal',2,1100);
  assert.equal(r2.index.get('a'),undefined);
  send('a','交付周五。',1,1000);
  assert.equal(session.getFullTranscript()[0].text,'交付周五。');
  assert.equal(r2.index.get('a')?.text,'交付周五。');
  send('b','确定在周三。',0,1100);
  assert.equal(r2.index.get('a')?.text,'交付周五。');

  send('b','确定在周六。',3,1100);
  send('c','本次项目的验收日期',0,4000);
  send('d','确定在周二。',0,4100);
  engine.handleTranscript({
    speaker:'user',segmentId:'c',rawSegmentIds:['c','d'],timestamp:4000,final:true,
    text:'本次项目的验收日期确定在周六。',editRevision:2,finalizedAt:Date.now(),
  });
  helper.structuredResponses.push(JSON.stringify({shouldRespond:false,reply:'',evidence:'not_required',sourceIds:[]}));
  engine.handleTranscript({
    speaker:'interviewer',segmentId:'q',timestamp:7000,final:true,
    text:'交付和验收分别在什么时候？',finalizedAt:Date.now(),
  });
  await new Promise(resolve=>setTimeout(resolve,420));
  assert.equal(helper.structuredCalls.length,1);
  const {prompt}=helper.structuredCalls[0];
  assert.match(prompt,/交付周五/);
  assert.match(prompt,/验收日期确定在周六/);
  assert.doesNotMatch(prompt,/周二|周三|CONTEXT: internal/);
});

test('an internal revision retracts the visible answer and removes its source from the next prompt',async t=>{
  const {engine,session,helper}=await makeEngine();
  helper.isLocalOnly=()=>false;
  helper.getCurrentModel=()=> 'natively';
  const {RealtimeReplyEngine}=await import('../../../dist-electron/electron/services/realtime-reply/RealtimeReplyEngine.js');
  const events=[];
  engine.realtimeReply=new RealtimeReplyEngine({
    sessionGeneration:session.getSessionGeneration(),modeId:'general',thirdParties:()=>[],
    allowed:()=>true,materials:async()=>[],emit:e=>events.push(e),llm:helper,
  });
  t.after(()=>engine.realtimeReply.stop());
  const first={speaker:'interviewer',segmentId:'a',timestamp:1000,final:true,text:'北馆的'};
  const second={...first,segmentId:'b',timestamp:1100,text:'场租是多少？'};
  const deliver=segment=>engine.handleTranscript({...segment,finalizedAt:Date.now()});
  const wait=()=>new Promise(resolve=>setTimeout(resolve,420));
  const reply=venue=>JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:venue+'的场租尚未确认。',sourceIds:[]});
  helper.structuredResponses.push(reply('北馆'),reply('南馆'));
  deliver(first);
  deliver(second);
  await wait();
  assert.equal(events[0].type,'show');
  const removed = [];
  engine.handleTranscript({...second, editRevision:1, text:'CONTEXT: internal synthetic'}, false, id => removed.push(id));
  assert.deepEqual(removed, [first.segmentId]);
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.ackRealtimeReply(events[0].key,()=>true),false);
  assert.equal(session.getFullTranscript().length,0);
  deliver({...first,segmentId:'new',timestamp:5100,text:'南馆的场租是多少？'});
  await wait();
  assert.equal(helper.structuredCalls.length,2);
  assert.doesNotMatch(helper.structuredCalls[1].prompt,/北馆|internal synthetic/);
  assert.equal(events.at(-1).type,'show');
});

test('R2 ignores internal prompts and repeated source revisions, preserving the full original question',async t=>{
  const {engine,session,helper}=await makeEngine();
  helper.isLocalOnly=()=>false;
  helper.getCurrentModel=()=> 'natively';
  const {RealtimeReplyEngine}=await import('../../../dist-electron/electron/services/realtime-reply/RealtimeReplyEngine.js');
  const events=[];
  engine.realtimeReply=new RealtimeReplyEngine({
    sessionGeneration:session.getSessionGeneration(),modeId:'general',thirdParties:()=>[],
    allowed:()=>true,materials:async()=>[],emit:e=>events.push(e),llm:helper,
  });
  t.after(()=>engine.realtimeReply.stop());
  const original={speaker:'interviewer',segmentId:'one',timestamp:10000,editRevision:0,final:true,
    text:'上一题不用回答了，运费是多少？'};
  const deliver=segment=>engine.handleTranscript({...segment,finalizedAt:Date.now()});
  const wait=()=>new Promise(resolve=>setTimeout(resolve,420));
  const reply=JSON.stringify({shouldRespond:true,evidence:'insufficient',reply:'运费尚未确认。',sourceIds:[]});
  helper.structuredResponses.push(reply,reply);
  deliver({...original,segmentId:'internal',timestamp:1000,text:'CONTEXT: internal synthetic'});
  deliver(original);await wait();
  assert.ok(engine.ackRealtimeReply(events.at(-1).key,()=>true));
  deliver(original);await wait();
  assert.equal(helper.structuredCalls.length,1);
  assert.doesNotMatch(helper.structuredCalls[0].prompt,/internal synthetic/);
  assert.equal(session.getFullUsage('history')[0].question,original.text);
  assert.equal(session.getFullUsage('history')[0].metadata.revision,0);
  deliver({...original,editRevision:1,text:'运费含税吗？'});await wait();
  assert.equal(helper.structuredCalls.length,1,'a historical revision cannot initiate another answer');
  assert.equal(events.at(-1).type,'retract');
  assert.equal(engine.ackRealtimeReply(events.at(-1).key,()=>true),false);
  assert.equal(session.getFullUsage('history').length,1);
  assert.equal(session.getFullTranscript()[0].text,'运费含税吗？');
});
