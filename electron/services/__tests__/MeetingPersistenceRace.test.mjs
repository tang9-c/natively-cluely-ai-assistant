import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../../MeetingPersistence.ts');
const source = fs.readFileSync(sourcePath, 'utf8');
function persistenceFixture(ts, failSave) {
  const calls = [];
  const mode = { id: 'fixture', name: 'Sales', templateType: 'sales' };
  const db = {
    saveMeeting(placeholder, start, duration, options) {
      calls.push('save');
      assert.equal(placeholder.isProcessed, false);
      assert.deepEqual(options.mode, mode);
      assert.deepEqual(options.dynamicActionArtifacts, []);
      if (failSave) throw new Error('fixture write failed');
    },
  };
  const modules = {
    crypto: { randomUUID: () => 'meeting-id' },
    electron: { BrowserWindow: { getAllWindows: () => [] } },
    './db/DatabaseManager': { DatabaseManager: { getInstance: () => db } },
    './services/SettingsManager': { SettingsManager: { getInstance: () => ({ getMeetingRetentionForWrite: () => 'forever' }) } },
    './services/ModesManager': { ModesManager: { getInstance: () => ({ getActiveMode: () => mode }) } },
    './services/dynamic-actions/DynamicActionArtifacts': { buildDynamicActionArtifacts: () => [] },
  };
  const exports = {};
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  new Function('require', 'exports', outputText)(id => modules[id] ?? {}, exports);
  const persistence = new exports.MeetingPersistence({
    canPersistMeeting: policy => policy === 'forever',
    flushInterimTranscript() {},
    getSessionStartTime: () => Date.now() - 5000,
    getMeetingMetadata: () => ({}),
    getFullTranscript: () => [],
    getFullUsage: () => [],
    reset: () => calls.push('reset'),
  });
  persistence.processAndSaveMeeting = async () => { calls.push('background'); };
  return { persistence, calls };
}

test('stopMeeting saves the recovery copy before reset and background processing', async () => {
  const { persistence, calls } = persistenceFixture((await import('typescript')).default, false);
  assert.equal(await persistence.stopMeeting(), 'meeting-id');
  assert.deepEqual(calls, ['save', 'reset', 'background']);
});

test('failed placeholder save preserves the session and stops background processing', async () => {
  const { persistence, calls } = persistenceFixture((await import('typescript')).default, true);
  await assert.rejects(persistence.stopMeeting(), /fixture write failed/);
  assert.deepEqual(calls, ['save']);
});

test('final routing assigns one stable ID before both session and IPC; interim stays uneditable', async () => {
  const ts = (await import('typescript')).default;
  const crypto = await import('node:crypto');
  const main = fs.readFileSync(path.resolve(__dirname, '../../main.ts'), 'utf8');
  const start = main.indexOf('  private routeTranscriptPayload(');
  const end = main.indexOf('  public injectBenchmarkTranscript(', start);
  const method = main.slice(start,end).replace('private routeTranscriptPayload','routeTranscriptPayload');
  const code = ts.transpileModule(`class Route { ${method} }`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const Route = new Function('crypto',`${code};return Route;`)(crypto);
  const route = new Route();
  const seen=[]; const sent=[];
  const { SessionTracker } = await import('../../../dist-electron/electron/SessionTracker.js');
  const tracker = new SessionTracker();
  route.logMeetingEchoDiagnostics=()=>{};
  route.intelligenceManager={getSessionGeneration:()=> tracker.getSessionGeneration(),findSpeakerIdentitySegment:p=>tracker.findEffectiveSpeakerVerificationSegment(p),handleTranscript:p=>{ seen.push({...p});tracker.addTranscript(p); }};
  route.transcriptIpcBatcher={enqueue:p=>sent.push(p)};
  route.routeTranscriptPayload({speaker:'user',text:'fictional',final:true});
  assert.ok(seen[0].segmentId);
  assert.equal(seen[0].segmentId,sent[0].segmentId);
  assert.equal(seen[0].sessionGeneration,tracker.getSessionGeneration());
  assert.equal(tracker.getFullTranscript()[0].segmentId,sent[0].segmentId);
  route.routeTranscriptPayload({speaker:'user',text:'interim',final:false});
  assert.equal(sent[1].segmentId,undefined);
});
