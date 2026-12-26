// electron/__tests__/MeetingPersistence.deep.test.mjs
//
// Phase 6 deep coverage for MeetingPersistence.js. Targets:
//   - stopMeeting(): duration<1s, doNotPersist metadata, LLM-summary failure paths
//   - processAndSaveMeeting(): background save with real DB writes
//   - recoverUnprocessedMeetings(): recovery, early-return, per-meeting error
//   - buildDynamicActionArtifactActionsFromUsage(): priority and edge cases
//
// Strategy: same as the base test — drive a real per-test DB through the
// embedded DatabaseManager/ModesManager/SettingsManager classes (which cannot
// be overridden externally). We isolate by giving each test its own userData
// directory and capturing state from the underlying DB.

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cjsRequire = createRequire(import.meta.url);

const mockWindows = [];
const testUserData = path.join(os.tmpdir(), `meeting-persist-deep-userdata-${process.hrtime.bigint()}`);
fs.mkdirSync(testUserData, { recursive: true });

const mockElectron = {
  app: {
    getPath: (name) => {
      if (name === 'userData') return testUserData;
      return os.tmpdir();
    },
    getAppPath: () => process.cwd(),
    isReady: () => true,
    isPackaged: false,
    whenReady: () => Promise.resolve(),
    getVersion: () => '0.0.0-test',
  },
  BrowserWindow: {
    getAllWindows: () => mockWindows,
  },
};
const electronPath = cjsRequire.resolve('electron');
cjsRequire.cache[electronPath] = {
  id: 'electron',
  filename: 'electron',
  loaded: true,
  exports: mockElectron,
  children: [],
  paths: [],
};

const repoRoot = path.resolve(__dirname, '../..');
const mpPath = path.resolve(repoRoot, 'dist-electron/electron/MeetingPersistence.js');
const smPath = path.resolve(repoRoot, 'dist-electron/electron/services/SettingsManager.js');
const mmPath = path.resolve(repoRoot, 'dist-electron/electron/services/ModesManager.js');
const dbmPath = path.resolve(repoRoot, 'dist-electron/electron/db/DatabaseManager.js');

const { MeetingPersistence, buildDynamicActionArtifactActionsFromUsage } = cjsRequire(mpPath);
const { SettingsManager } = cjsRequire(smPath);
const { ModesManager } = cjsRequire(mmPath);
const { DatabaseManager } = cjsRequire(dbmPath);

function buildMockSession(opts = {}) {
  const startTime = opts.startTime ?? Date.now() - 5000;
  const transcript = opts.transcript ?? [
    { speaker: 'user', text: 'Hello there', timestamp: startTime + 1 },
    { speaker: 'assistant', text: 'Hi!', timestamp: startTime + 2 },
    { speaker: 'user', text: 'How are you?', timestamp: startTime + 3 },
    { speaker: 'assistant', text: 'Good, thanks!', timestamp: startTime + 4 },
  ];
  return {
    _transcript: transcript,
    _usage: opts.usage ?? [],
    _metadata: opts.metadata ?? null,
    _resetCount: 0,
    _flushedCount: 0,
    flushInterimTranscript() { this._flushedCount += 1; },
    getSessionStartTime() { return startTime; },
    getFullTranscript() { return [...this._transcript]; },
    getEffectiveFullTranscript() { return [...(opts.effectiveTranscript ?? this._transcript)]; },
    getFullUsage() { return [...this._usage]; },
    getFullSessionContext() { return 'full context'; },
    canPersistMeeting(retention) { return retention !== 'never' && !this._metadata?.doNotPersist; },
    getMeetingMetadata() { return this._metadata; },
    reset() { this._resetCount += 1; },
  };
}

function buildMockLLMHelper(opts = {}) {
  const calls = [];
  return {
    generateMeetingSummary: async (a, b, c) => {
      calls.push({ a, b, c });
      if (opts.shouldThrow) throw new Error('LLM exploded');
      // alternate between title (1st) and summary (2nd)
      const isTitle = calls.length === 1;
      if (isTitle) return opts.titleResponse ?? null;
      return opts.summaryResponse ?? null;
    },
    _calls: calls,
  };
}

async function waitFor(predicate, maxMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    const result = predicate();
    if (result) return result;
    await new Promise(r => setTimeout(r, 10));
  }
  return null;
}

async function waitForMeeting(db, id, maxMs = 3000) {
  return waitFor(() => {
    try {
      return db.getMeetingDetails(id);
    } catch {
      return null;
    }
  }, maxMs);
}

function setRetention(value) {
  const sm = SettingsManager.getInstance();
  const original = sm.get.bind(sm);
  sm.get = (key) => {
    if (key === 'meetingRetention') return value;
    if (key === 'providerDataScopes') return undefined;
    return original(key);
  };
  return () => { sm.get = original; };
}

test('summary uses corrected identities while saved audio channels stay unchanged', async t => {
  const db = DatabaseManager.getInstance();
  const session = buildMockSession({ metadata: { title: '声纹归属' } });
  session._transcript[0].speakerIdentityCorrection = { identity: 'other', source: 'user', correctedAt: 1 };
  session._transcript[2].speaker = 'interviewer';
  session._transcript[2].speakerVerification = {
    provider: 'local-speaker-verification', profileId: 'me', isMe: true, confidence: 0.94, threshold: 0.72,
  };
  let summaryContext;
  const persistence = new MeetingPersistence(session, {
    async generateMeetingSummary(_prompt, context) {
      if (context.includes('Hello there')) summaryContext ??= context;
      return JSON.stringify({ overview: '测试摘要', keyPoints: ['要点'], actionItems: [] });
    },
  });
  const id = await persistence.stopMeeting();
  t.after(() => db.deleteMeeting(id));
  const saved = await waitFor(() => {
    const meeting = db.getMeetingDetails(id);
    return meeting?.isProcessed && meeting;
  });
  assert.ok(saved);
  assert.equal(saved.transcript[0].speaker, 'user');
  assert.equal(saved.transcript[2].speaker, 'interviewer');
  assert.match(summaryContext, /\[其他参会者\]: Hello there/);
  assert.match(summaryContext, /\[ME\]: How are you/);
});

test('a failed summary can be retried from the saved transcript without overwriting manual edits', async t => {
  const db = DatabaseManager.getInstance();
  const session = buildMockSession({ metadata: { title: '原会议标题' }, usage: [{
    type: 'assist', timestamp: 1, answer: '确认验证范围',
    metadata: { source: 'dynamic_action', actionId: 'a1', modeTemplateType: 'fde', actionType: 'next_step',
      outputType: 'text', generationStatus: 'completed' },
  }] });
  let online = false;
  let summaryContext = '';
  const persistence = new MeetingPersistence(session, {
    async generateMeetingSummary(_prompt, context) {
      if (!online) throw new Error('offline');
      if (context.includes('Hello there')) summaryContext = context;
      return JSON.stringify({ overview: '恢复后的摘要', keyPoints: ['恢复后的要点'], actionItems: [] });
    },
  });
  const id = await persistence.stopMeeting();
  t.after(() => db.deleteMeeting(id));
  await waitFor(() => db.getMeetingDetails(id)?.detailedSummary?.generationStatus === 'failed');
  const initial = db.getMeetingDetails(id);
  assert.equal(initial.detailedSummary.generationStatus, 'failed');
  assert.equal(initial.postCallInputs, undefined);
  const { postCallInputs } = db.getMeetingDetails(id, { includePostCallInputs: true });
  assert.ok(postCallInputs.mode?.id);
  assert.equal(postCallInputs.dynamicActionArtifacts[0].structuredSummary, '确认验证范围');
  assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: false, error: 'generation_failed' });
  assert.deepEqual(db.getMeetingDetails(id), initial);

  assert.equal(db.updateMeetingSummary(id, { overview: '人工补充摘要' }), true);
  online = true;
  assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: true });
  const saved = db.getMeetingDetails(id);
  assert.match(summaryContext, /Hello there/);
  assert.equal(saved.detailedSummary.generationStatus, 'success');
  assert.equal(saved.detailedSummary.overview, '人工补充摘要');
  assert.deepEqual(saved.detailedSummary.keyPoints, ['恢复后的要点']);
  assert.equal(saved.title, '原会议标题');
  assert.deepEqual(saved.transcript, initial.transcript);
  assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: false, error: 'not_retryable' });
});

test('summary retry rejects concurrent work and discards a result for an outdated transcript', async t => {
  const db = DatabaseManager.getInstance();
  const id = 'retry-revision';
  const transcript = buildMockSession().getFullTranscript();
  db.saveMeeting({ id, title: '保留标题', summary: '', isProcessed: true, transcript,
    detailedSummary: { generationStatus: 'failed', actionItems: [], keyPoints: [] } }, Date.now(), 5000);
  t.after(() => db.deleteMeeting(id));
  let finish;
  let calls = 0;
  const contexts = [];
  const persistence = new MeetingPersistence(buildMockSession(), {
    generateMeetingSummary: (_prompt, context) => {
      contexts.push(context);
      if (++calls === 1) return new Promise(resolve => { finish = resolve; });
      return Promise.resolve(JSON.stringify({ overview: '最新摘要', actionItems: [], keyPoints: [] }));
    },
  });
  const pending = persistence.retryMeetingSummary(id);
  assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: false, error: 'in_progress' });
  assert.equal(calls, 1);
  const { transcript: [segment], editState } = db.getMeetingDetails(id);
  assert.equal(db.applyMeetingEdit({ meetingId: id, expectedRevision: editState.meetingRevision,
    operation: { type: 'text', segmentId: segment.segmentId, text: '修改后的转录' } }).ok, true);
  finish(JSON.stringify({ overview: '旧摘要', actionItems: [], keyPoints: [] }));
  assert.deepEqual(await pending, { ok: false, error: 'transcript_changed' });
  const saved = db.getMeetingDetails(id);
  assert.equal(saved.detailedSummary.generationStatus, 'failed');
  assert.equal(saved.transcript[0].text, '修改后的转录');
  assert.notEqual(saved.editState.summarySourceRevision, saved.editState.transcriptRevision);
  assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: true });
  const refreshed = db.getMeetingDetails(id);
  assert.match(contexts[2], /修改后的转录/);
  assert.equal(refreshed.editState.summarySourceRevision, refreshed.editState.transcriptRevision);
});

test('retry uses the saved mode template and a legacy meeting uses the generic template', async t => {
  const db = DatabaseManager.getInstance();
  const { TEMPLATE_NOTE_SECTIONS } = cjsRequire(mmPath);
  const section = TEMPLATE_NOTE_SECTIONS.fde[0].title;
  const requests = [];
  const persistence = new MeetingPersistence(buildMockSession(), {
    async generateMeetingSummary(_prompt, context) {
      if (context.includes('完整会议转录')) requests.push(context);
      return JSON.stringify({ overview: '摘要', sections: { [section]: ['验证结论'] } });
    },
  });
  for (const [id, inputs] of [
    ['retry-mode', { mode: { id: 'removed-fde-mode', name: '原 FDE 模式', templateType: 'fde' }, dynamicActionArtifacts: [] }],
    ['retry-legacy', undefined],
  ]) {
    db.saveMeeting({ id, title: id, summary: '', isProcessed: true, transcript: buildMockSession().getFullTranscript(),
      detailedSummary: { generationStatus: 'failed', actionItems: [], keyPoints: [],
        sections: [{ title: '旧模板分区', bullets: [] }],
        acceptedDecisionRecords: [{ actionId: 'd1', decision: '保留已确认决策', sourceActionId: 'd1' }],
      } }, Date.now(), 5000, inputs);
    t.after(() => db.deleteMeeting(id));
    assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: true });
  }
  assert.ok(requests[0].includes(section));
  assert.ok(!requests[1].includes(section));
  assert.deepEqual(db.getMeetingDetails('retry-mode').detailedSummary.sections[0].bullets, ['验证结论']);
  const legacy = db.getMeetingDetails('retry-legacy');
  assert.equal(legacy.detailedSummary.sections.length, 0);
  assert.equal(legacy.detailedSummary.acceptedDecisionRecords[0].decision, '保留已确认决策');
});

test('retry rejects missing, unfinished and short meetings before invoking a provider', async t => {
  const db = DatabaseManager.getInstance();
  let calls = 0;
  const persistence = new MeetingPersistence(buildMockSession(), { generateMeetingSummary: async () => { calls++; } });
  assert.deepEqual(await persistence.retryMeetingSummary('missing-retry-id'), { ok: false, error: 'not_found' });
  for (const [id, isProcessed, error] of [
    ['retry-unfinished', false, 'not_retryable'],
    ['retry-short', true, 'transcript_too_short'],
  ]) {
    db.saveMeeting({ id, title: id, summary: '', isProcessed, transcript: buildMockSession().getFullTranscript().slice(0, 2),
      detailedSummary: { generationStatus: 'failed', actionItems: [], keyPoints: [] } }, Date.now(), 5000);
    t.after(() => db.deleteMeeting(id));
    assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: false, error });
  }
  assert.equal(calls, 0);
});

test('retry respects the cloud transcript and post-call summary scope rules', async t => {
  const db = DatabaseManager.getInstance();
  const { LLMHelper } = cjsRequire(path.resolve(repoRoot, 'dist-electron/electron/LLMHelper.js'));
  const id = 'retry-scope';
  db.saveMeeting({ id, title: '受限会议', summary: '', isProcessed: true, transcript: buildMockSession().getFullTranscript(),
    detailedSummary: { generationStatus: 'failed', actionItems: [], keyPoints: [] } }, Date.now(), 5000);
  t.after(() => db.deleteMeeting(id));
  const before = db.getMeetingDetails(id);
  for (const deniedScope of ['transcript', 'post_call_summary']) {
    let cloudChecks = 0;
    const denied = [];
    const helper = {
      useOllama: false,
      getProviderScopePolicy: () => ({ [deniedScope]: false }),
      logScopeFallback: (scope, action) => denied.push({ scope, action }),
      hasNatively: () => { cloudChecks++; return false; },
      generateMeetingSummary: LLMHelper.prototype.generateMeetingSummary,
    };
    const persistence = new MeetingPersistence(buildMockSession(), helper);
    assert.deepEqual(await persistence.retryMeetingSummary(id), { ok: false, error: 'generation_failed' });
    assert.deepEqual(denied, [{ scope: deniedScope, action: 'omitting' }]);
    assert.equal(cloudChecks, 0);
    assert.deepEqual(db.getMeetingDetails(id), before);
  }
});

describe('MeetingPersistence.deep — stopMeeting duration branches', () => {
  let restoreRetention;

  beforeEach(() => {
    restoreRetention = setRetention('forever');
    mockWindows.length = 0;
  });
  afterEach(() => {
    restoreRetention();
  });

  test('duration exactly 500ms is <1000ms → returns null and resets session', async () => {
    const session = buildMockSession({ startTime: Date.now() - 500 });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    assert.equal(result, null);
    assert.equal(session._resetCount, 1);
    // LLM should never be called for too-short meetings
    assert.equal(llm._calls.length, 0);
  });

  test('duration 999ms is still too short', async (t) => {
    const now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const session = buildMockSession({ startTime: now - 999 });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    assert.equal(result, null);
  });

  test('duration 1001ms is processed (just above threshold)', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession({ startTime: Date.now() - 1001 });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    assert.ok(result, 'meeting id must be returned');
    // Wait for final save to complete
    const final = await waitFor(() => {
      const meeting = db.getMeetingDetails(result);
      return meeting?.title !== 'Processing...' ? meeting : null;
    });
    assert.ok(final);
    assert.equal(final.id, result);
  });
});

describe('MeetingPersistence.deep — stopMeeting metadata.scenario + doNotPersist', () => {
  let restoreRetention;

  beforeEach(() => {
    restoreRetention = setRetention('forever');
    mockWindows.length = 0;
  });
  afterEach(() => { restoreRetention(); });

  test('metadata.scenario is captured via getMeetingMetadata but does not break persistence', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession({
      metadata: { scenario: 'sales', title: 'Sprint' },
    });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    assert.ok(result);
    const final = await waitFor(() => {
      const meeting = db.getMeetingDetails(result);
      return meeting?.title === 'Sprint' ? meeting : null;
    });
    assert.ok(final);
    assert.equal(final.title, 'Sprint');
  });

  test('doNotPersist=true in metadata returns null and skips DB save', async () => {
    const db = DatabaseManager.getInstance();
    const beforeIds = new Set(db.getUnprocessedMeetings().map(m => m.id));
    const session = buildMockSession({
      startTime: Date.now() - 5000,
      metadata: { doNotPersist: true },
    });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    assert.equal(result, null);
    // No new unprocessed meeting should have appeared
    const afterIds = new Set(db.getUnprocessedMeetings().map(m => m.id));
    const newOnes = [...afterIds].filter(id => !beforeIds.has(id));
    assert.equal(newOnes.length, 0, 'no meeting should have been saved');
    // LLM should never be invoked
    assert.equal(llm._calls.length, 0);
  });

  test('metadata.source overrides default "manual" source', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession({
      metadata: { source: 'calendar', title: 'WithSource' },
    });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    const final = await waitFor(() => {
      const meeting = db.getMeetingDetails(result);
      return meeting?.source === 'calendar' ? meeting : null;
    });
    assert.ok(final);
    assert.equal(final.source, 'calendar');
  });

  test('metadata.calendarEventId persists to DB', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession({
      metadata: { calendarEventId: 'evt-deep-001', title: 'CalEvent' },
    });
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const result = await mp.stopMeeting();
    const final = await waitFor(() => {
      const meeting = db.getMeetingDetails(result);
      return meeting?.calendarEventId === 'evt-deep-001' ? meeting : null;
    });
    assert.ok(final);
    assert.equal(final.calendarEventId, 'evt-deep-001');
  });
});

async function processSavedMeeting(mp, snapshot, id, ...rest) {
 const db=DatabaseManager.getInstance();
 db.saveMeeting({id,title:'Processing...',date:new Date().toISOString(),duration:'1:00',summary:'Generating summary...',
  calendarEventId:rest[0]?.calendarEventId,source:rest[0]?.source,detailedSummary:{actionItems:[],keyPoints:[]},
  transcript:snapshot.transcript.map((s,i)=>({...s,timestamp:s.timestamp ?? i})),usage:snapshot.usage,isProcessed:false},snapshot.startTime,snapshot.durationMs);
 return mp.processAndSaveMeeting(snapshot,id,...rest);
}

describe('MeetingPersistence.deep — processAndSaveMeeting LLM failure paths', () => {
  let restoreRetention;
  beforeEach(() => { restoreRetention = setRetention('forever'); mockWindows.length = 0; });
  afterEach(() => { restoreRetention(); });

  function buildSnapshot(overrides = {}) {
    return {
      transcript: overrides.transcript ?? [
        { speaker: 'user', text: 'a', timestamp: 1 },
        { speaker: 'assistant', text: 'b', timestamp: 2 },
        { speaker: 'user', text: 'c', timestamp: 3 },
        { speaker: 'assistant', text: 'd', timestamp: 4 },
      ],
      usage: overrides.usage ?? [],
      startTime: overrides.startTime ?? 1000,
      durationMs: overrides.durationMs ?? 60000,
      context: overrides.context ?? 'transcript hint',
    };
  }

  test('LLM throwing returns null but meeting is still saved with placeholder summary', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const llm = buildMockLLMHelper({ shouldThrow: true });
    const mp = new MeetingPersistence(session, llm);

    const snap = buildSnapshot();
    await processSavedMeeting(mp, snap, 'm-llm-fail');

    const final = db.getMeetingDetails('m-llm-fail');
    assert.ok(final, 'meeting must still be saved when LLM throws');
    // Meeting should NOT appear in unprocessed list
    const unprocessed = db.getUnprocessedMeetings();
    assert.equal(unprocessed.find(m => m.id === 'm-llm-fail'), undefined,
      'meeting must no longer be in unprocessed list');
    assert.ok(final.detailedSummary, 'detailed summary should still be set');
  });

  test('dynamic_action_artifact actions are merged into artifact by usage source', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);

    const usage = [
      {
        timestamp: 1000,
        question: 'q1',
        answer: 'a1',
        metadata: { source: 'dynamic_action', actionId: 'd1', actionType: 'followup_email', outputType: 'text', generationStatus: 'completed' },
      },
      {
        timestamp: 2000,
        question: 'q2',
        answer: 'a2',
        metadata: { source: 'dynamic_action', actionId: 'd2', actionType: 'prep_brief', outputType: 'text', generationStatus: 'completed' },
      },
    ];
    const snap = buildSnapshot({ usage });
    await processSavedMeeting(mp, snap, 'm-artifact');

    const final = db.getMeetingDetails('m-artifact');
    assert.ok(final, 'meeting must be saved');
    assert.ok(final.usage && final.usage.length === 2, 'both usage entries must be persisted');
  });

  test('mode snapshot captured via session when metadata includes modeSnapshot', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    const snap = buildSnapshot();
    await processSavedMeeting(mp,
      snap,
      'm-mode',
      { title: 'Mode-Test' },
      { id: 'mode-sales', name: 'Sales', templateType: 'sales' },
    );
    const final = db.getMeetingDetails('m-mode');
    assert.ok(final);
    assert.equal(final.title, 'Mode-Test');
  });

  test('metadata.title takes precedence over LLM-generated title', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const llm = buildMockLLMHelper({ titleResponse: 'LLM-title-should-not-be-used' });
    const mp = new MeetingPersistence(session, llm);
    const snap = buildSnapshot();
    await processSavedMeeting(mp, snap, 'm-title-precedence', { title: 'meta-title' });
    const final = db.getMeetingDetails('m-title-precedence');
    assert.equal(final.title, 'meta-title');
  });

  test('LLM summary with sections format is parsed correctly', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const calls = [];
    const llm = {
      generateMeetingSummary: async () => {
        calls.push(true);
        if (calls.length === 1) return 'Custom Title';
        return JSON.stringify({
          overview: 'overview text',
          actionItems: ['保留行动任务'],
          sections: { '结果': ['x', 'y'], '客户背景': [], '行动项': ['保留行动任务'] },
        });
      },
    };
    const mp = new MeetingPersistence(session, llm);
    const snap = buildSnapshot();
    await processSavedMeeting(mp,
      snap,
      'm-sections',
      null,
      { id: 'mode-sales', name: 'Sales', templateType: 'sales' },
    );
    const final = db.getMeetingDetails('m-sections');
    assert.ok(final);
    assert.equal(final.title, 'Custom Title');
    assert.equal(final.detailedSummary.overview, 'overview text');
    assert.deepEqual(final.detailedSummary.sections, [{ title: '结果', bullets: ['x', 'y'] }, { title: '客户背景', bullets: [] }, { title: '需求发现', bullets: [] }, { title: '产品', bullets: [] }, { title: '异议', bullets: [] }]);
    assert.deepEqual(final.detailedSummary.actionItems, ['保留行动任务']);
    assert.equal(final.detailedSummary.actionItemsStructured.filter(item => item.text === '保留行动任务').length, 1);
  });

  test('malformed LLM summary preserves mode sections with empty bullets', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const llm = buildMockLLMHelper({
      titleResponse: 'Custom Title',
      summaryResponse: 'this is not valid json at all {',
    });
    const mp = new MeetingPersistence(session, llm);
    const snap = buildSnapshot();

    await processSavedMeeting(mp,
      snap,
      'm-bad-json-sections',
      null,
      { id: 'mode-sales', name: 'Sales', templateType: 'sales' },
    );

    const final = db.getMeetingDetails('m-bad-json-sections');
    assert.ok(final);
    assert.equal(final.title, 'Custom Title');
    assert.ok(Array.isArray(final.detailedSummary.sections));
    assert.deepEqual(final.detailedSummary.sections.map(section => section.title), ['结果', '客户背景', '需求发现', '产品', '异议']);
    assert.equal(final.detailedSummary.schemaVersion, 3);
    assert.deepEqual(final.detailedSummary.actionItems, []);
    assert.deepEqual(final.detailedSummary.actionItemsStructured, []);
    assert.deepEqual(
      final.detailedSummary.sections.map(section => section.bullets),
      [[], [], [], [], []],
    );
  });

  test('long meeting summary uses chunks that include tail content', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    const calls = [];
    const llm = {
      generateMeetingSummary: async (prompt, context) => {
        calls.push({ prompt, context });
        if (calls.length === 1) return '中文会议标题';
        if (prompt.includes('归并')) {
          return JSON.stringify({
            overview: '完整会议摘要',
            keyPoints: ['头部事项', '尾部事项'],
            actionItems: ['尾部确认下周提供测试数据'],
            decisions: ['先按只读方式验证'],
            openQuestions: [],
          });
        }
        return JSON.stringify({
          overview: context.includes('尾部确认下周提供测试数据') ? '尾部摘要' : '片段摘要',
          keyPoints: [],
          actionItems: context.includes('尾部确认下周提供测试数据') ? ['尾部确认下周提供测试数据'] : [],
          decisions: [],
          openQuestions: [],
        });
      },
    };
    const mp = new MeetingPersistence(session, llm);
    const context = `头部事项\n${'中间填充。'.repeat(12000)}\n尾部确认下周提供测试数据`;

    await processSavedMeeting(mp,
      buildSnapshot({
        context,
        transcript: [
          { speaker: '客户', text: '头部事项', timestamp: 1 },
          { speaker: '客户', text: '中间填充。'.repeat(12000), timestamp: 2 },
          { speaker: '客户', text: '尾部确认下周提供测试数据', timestamp: 3 },
        ],
      }),
      'm-full-transcript-summary',
    );

    const final = db.getMeetingDetails('m-full-transcript-summary');
    assert.equal(final.detailedSummary.overview, '完整会议摘要');
    assert.deepEqual(final.detailedSummary.actionItems, ['尾部确认下周提供测试数据']);
    assert.ok(calls.some((call) => call.context.includes('尾部确认下周提供测试数据')));
  });

  test('LLM post-call enhancements are merged into detailedSummary', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    let callIndex = 0;
    const llm = {
      generateMeetingSummary: async () => {
        callIndex += 1;
        if (callIndex === 1) return '中文会议标题';
        if (callIndex === 2) {
          return JSON.stringify({
            overview: '客户确认 FDE 验证安排。',
            keyPoints: [],
            actionItems: ['客户下周提供测试数据'],
            decisions: ['第一阶段只读接入 PLM'],
            openQuestions: [],
          });
        }
        return JSON.stringify({
          coachingInsights: [
            {
              type: 'fde_validation_gap',
              title: '验证材料需要明确',
              detail: '客户已经确认测试数据，需要继续明确验收口径。',
              severity: 'opportunity',
              evidence: '客户下周提供测试数据',
            },
          ],
          followUpDraft: '您好，我们会基于只读接入范围准备验证材料。',
        });
      },
    };
    const mp = new MeetingPersistence(session, llm);

    await processSavedMeeting(mp,
      buildSnapshot({
        context: '客户下周提供测试数据。第一阶段只读接入 PLM。',
        transcript: [
          { speaker: '客户', text: '客户下周提供测试数据。', timestamp: 1 },
          { speaker: '我们', text: '第一阶段只读接入 PLM。', timestamp: 2 },
          { speaker: '客户', text: '好的。', timestamp: 3 },
        ],
      }),
      'm-llm-enhancements',
      null,
      { id: 'mode-fde', name: 'FDE', templateType: 'fde' },
    );

    const final = db.getMeetingDetails('m-llm-enhancements');
    assert.equal(final.detailedSummary.coachingInsights[0].title, '验证材料需要明确');
    assert.match(final.detailedSummary.followUpDraft, /只读接入范围/);
  });
});

describe('MeetingPersistence.deep — recoverUnprocessedMeetings edge cases', () => {
  let restoreRetention;
  beforeEach(() => { restoreRetention = setRetention('forever'); mockWindows.length = 0; });
  afterEach(() => { restoreRetention(); });

  test('returns early without throwing when DB has no unprocessed meetings', async () => {
    const session = buildMockSession();
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    // No prior meetings — should simply no-op
    await mp.recoverUnprocessedMeetings();
    // If we reach here without throwing, the early-return branch was exercised.
    assert.ok(true);
  });

  test('recovers a meeting marked isProcessed=false', async () => {
    const db = DatabaseManager.getInstance();
    db.saveMeeting({
      id: 'm-rec-deep',
      title: 'TBD',
      date: new Date().toISOString(),
      duration: '0:30',
      summary: 'Generating summary...',
      detailedSummary: { actionItems: [], keyPoints: [] },
      transcript: [
        { speaker: 'user', text: 'a', timestamp: 1 },
        { speaker: 'assistant', text: 'b', timestamp: 2 },
        { speaker: 'user', text: 'c', timestamp: 3 },
      ],
      usage: [],
      isProcessed: false,
    }, Date.now() - 60000, 30000);

    const session = buildMockSession();
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);

    await mp.recoverUnprocessedMeetings();
    const final = db.getMeetingDetails('m-rec-deep');
    assert.ok(final);
    // After recovery the meeting must no longer appear in the unprocessed list
    const unprocessed = db.getUnprocessedMeetings();
    assert.equal(unprocessed.find(m => m.id === 'm-rec-deep'), undefined,
      'recovered meeting must no longer be in unprocessed list');
  });

  test('recovers multiple unprocessed meetings in sequence', async () => {
    const db = DatabaseManager.getInstance();
    for (let i = 0; i < 3; i += 1) {
      db.saveMeeting({
        id: `m-rec-multi-${i}`,
        title: 'TBD',
        date: new Date().toISOString(),
        duration: '0:30',
        summary: 'Generating summary...',
        detailedSummary: { actionItems: [], keyPoints: [] },
        transcript: [
          { speaker: 'user', text: 'a', timestamp: 1 },
          { speaker: 'assistant', text: 'b', timestamp: 2 },
          { speaker: 'user', text: 'c', timestamp: 3 },
        ],
        usage: [],
        isProcessed: false,
      }, Date.now() - 60000, 30000);
    }

    const session = buildMockSession();
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);

    await mp.recoverUnprocessedMeetings();
    const unprocessed = db.getUnprocessedMeetings();
    for (let i = 0; i < 3; i += 1) {
      assert.equal(unprocessed.find(m => m.id === `m-rec-multi-${i}`), undefined,
        `meeting ${i} should no longer be in unprocessed list after recovery`);
      const final = db.getMeetingDetails(`m-rec-multi-${i}`);
      assert.ok(final, `meeting ${i} should be saved`);
    }
  });
});

describe('MeetingPersistence.deep — buildDynamicActionArtifactActionsFromUsage edge cases', () => {
  test('handles usage entries missing actionType but with all other fields', () => {
    const usage = [
      {
        timestamp: 1, question: 'q', answer: 'a',
        metadata: { source: 'dynamic_action', actionId: 'x', outputType: 'text' },
      },
    ];
    const result = buildDynamicActionArtifactActionsFromUsage(usage);
    // The export collapses entries that don't have BOTH actionType and outputType.
    assert.equal(result.length, 0, 'missing actionType must be skipped');
  });

  test('orders duplicates by status priority when both have full metadata', () => {
    const baseMeta = { source: 'dynamic_action', actionId: 'a', actionType: 't', outputType: 'text' };
    const usage = [
      { timestamp: 100, question: 'q', answer: '', metadata: { ...baseMeta, generationStatus: 'accepted' } },
      { timestamp: 200, question: 'q', answer: 'a', metadata: { ...baseMeta, generationStatus: 'completed' } },
      { timestamp: 50, question: 'q', answer: 'a', metadata: { ...baseMeta, generationStatus: 'auto_generated' } },
    ];
    const result = buildDynamicActionArtifactActionsFromUsage(usage);
    assert.equal(result.length, 1, 'duplicates by id collapse to one entry');
    assert.equal(result[0].status, 'completed', 'highest priority status wins');
    // createdAt should come from the earliest timestamp
    assert.equal(result[0].createdAt, 50);
  });

  test('treats entries with no metadata key as non-dynamic-action', () => {
    const usage = [
      { timestamp: 1, question: 'q', answer: 'a' }, // no metadata at all
      { timestamp: 2, question: 'q', answer: 'a', metadata: { source: 'other' } },
    ];
    const result = buildDynamicActionArtifactActionsFromUsage(usage);
    assert.equal(result.length, 0);
  });

  test('skips entries where source is dynamic_action but missing required id', () => {
    const usage = [
      { timestamp: 1, question: 'q', answer: 'a', metadata: { source: 'dynamic_action', actionType: 't', outputType: 'text' } },
    ];
    const result = buildDynamicActionArtifactActionsFromUsage(usage);
    assert.equal(result.length, 0, 'missing actionId must skip');
  });
});


describe('A2 durable snapshot boundary', () => {
  let restoreRetention;
  beforeEach(() => { restoreRetention = setRetention('forever'); mockWindows.length = 0; });
  afterEach(() => { restoreRetention(); mockWindows.length = 0; });

  test('A2-P1 SQLite first-write rollback rejects stop and preserves the only transcript', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    session.reset = function () { this._resetCount++; this._transcript = []; this._metadata = null; };
    const original = [...session._transcript];
    const llm = buildMockLLMHelper();
    const mp = new MeetingPersistence(session, llm);
    db.db.exec("CREATE TRIGGER a2_fail_placeholder BEFORE INSERT ON meetings BEGIN SELECT RAISE(ABORT, 'A2 injected write failure'); END");
    try {
      await assert.rejects(mp.stopMeeting(), /A2 injected write failure/);
      assert.deepEqual(session.getFullTranscript(), original);
      assert.equal(session._resetCount, 0);
      assert.equal(llm._calls.length, 0);
    } finally { db.db.exec('DROP TRIGGER a2_fail_placeholder'); }
    const id = await mp.stopMeeting();
    assert.deepEqual(db.getMeetingDetails(id).transcript.map(s => s.text), original.map(s => s.text));
    assert.equal(session._resetCount, 1);
  });

  test('A2-P2 unavailable database rejects writes rather than reporting success', () => {
    const db = DatabaseManager.getInstance();
    const connection = db.db;
    db.db = null;
    try {
      assert.throws(() => db.saveMeeting({id: 'A2-unavailable'}, Date.now(), 5000), /DB not initialized/);
    } finally { db.db = connection; }
  });
});


describe('A2 background persistence scheduling', () => {
  let restoreRetention;
  beforeEach(() => { restoreRetention = setRetention('forever'); });
  afterEach(() => { restoreRetention(); });
  test('A2-P3 late A title completes after B and updates only its durable snapshot', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession();
    session.reset = function () { this._transcript = []; this._metadata = null; };
    let release;
    const delayedTitle = new Promise(resolve => {release = resolve;});
    let calls = 0;
    const llm = {generateMeetingSummary: async () => {
      if (++calls === 1) return delayedTitle;
      return JSON.stringify({keyPoints: ['fixture point'], actionItems: [], decisions: [], openQuestions: []});
    }};
    const mp = new MeetingPersistence(session, llm);
    const aText = session.getFullTranscript().map(s => s.text);
    const a = await mp.stopMeeting();
    assert.equal(db.getMeetingDetails(a).title, 'Processing...');
    session._transcript = [{speaker: 'user', text: 'B isolated fixture', timestamp: Date.now()}];
    const b = await mp.stopMeeting();
    await waitFor(() => db.getMeetingDetails(b)?.title !== 'Processing...');
    release('A fixture title');
    assert.ok(await waitFor(() => db.getMeetingDetails(a)?.title === 'A fixture title'));
    assert.deepEqual(db.getMeetingDetails(a).transcript.map(s => s.text), aText);
    assert.deepEqual(db.getMeetingDetails(b).transcript.map(s => s.text), ['B isolated fixture']);
  });

  test('A2-P4 final-write transaction failure preserves recoverable placeholder transcript', async () => {
    const db = DatabaseManager.getInstance();
    const session = buildMockSession({transcript: [{speaker: 'user', text: 'durable fixture', timestamp: Date.now()}]});
    db.db.exec("CREATE TRIGGER a2_fail_final BEFORE UPDATE OF summary_json ON meetings WHEN NEW.is_processed = 1 BEGIN SELECT RAISE(ABORT, 'A2 final-write failure'); END");
    try {
      const id = await new MeetingPersistence(session, buildMockLLMHelper()).stopMeeting();
      await new Promise(resolve => setImmediate(resolve));
      const row = db.getMeetingDetails(id);
      assert.equal(row.title, 'Processing...');
      assert.deepEqual(row.transcript.map(s => s.text), ['durable fixture']);
      assert.equal(db.db.prepare('SELECT is_processed FROM meetings WHERE id = ?').get(id).is_processed, 0);
    } finally {db.db.exec('DROP TRIGGER a2_fail_final');}
  });
});
