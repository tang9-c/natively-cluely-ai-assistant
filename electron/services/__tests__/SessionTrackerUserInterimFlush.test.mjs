// SessionTrackerUserInterimFlush.test.mjs
//
// Regression: when the user (mic) speaker has an unfinalized interim transcript
// at stop-meeting time, stopMeeting() → session.flushInterimTranscript() must
// promote that interim segment to final and persist it, otherwise the user's
// last utterance is silently dropped from the saved meeting.
//
// The interviewer path already has this protection via lastInterimInterviewer.
// The user path did not — handleTranscript() (line ~316-320) only logs user
// segments and never caches the latest interim, so flushInterimTranscript()
// has no field to flush.
//
// These tests pin the behavior in the source so a regression is loud.

import { test } from 'node:test';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(__dirname, '../../SessionTracker.ts');
const source = fs.readFileSync(sourcePath, 'utf8');

test('SessionTracker caches the latest interim USER segment (mirror of interviewer path)', () => {
  // Must declare a field analogous to lastInterimInterviewer
  assert.match(
    source,
    /private\s+lastInterimUser\s*:\s*TranscriptSegment\s*\|\s*null\s*=\s*null\s*;?/,
    'SessionTracker must declare a lastInterimUser field so the user speaker has the same interim caching as interviewer'
  );
});

test('only a matching final clears the pending interim for each speaker', () => {
  const { SessionTracker } = loadReplyModule('electron/SessionTracker.ts', { './llm': {} });
  for (const speaker of ['user', 'interviewer']) {
    const tracker = new SessionTracker();
    const preview = {speaker, segmentId:'a', text:'预览', final:false, editRevision:2, timestamp:1000};
    const pending = () => speaker === 'user' ? tracker.getLastInterimUser() : tracker.getLastInterimInterviewer();
    tracker.handleTranscript(preview);
    assert.equal(pending()?.text, '预览');
    tracker.handleTranscript({...preview, segmentId:'b', final:true});
    tracker.handleTranscript({...preview, editRevision:1, final:true});
    assert.equal(pending()?.text, '预览');
    tracker.handleTranscript({...preview, final:true, text:'定稿'});
    assert.equal(pending(), null);
  }
});

test('flushInterimTranscript promotes BOTH interviewer and user interim segments', () => {
  const start = source.indexOf('flushInterimTranscript(): void');
  assert.ok(start >= 0, 'flushInterimTranscript method must exist');
  const nextMethod = source.indexOf('\n    public ', start + 1);
  const end = nextMethod >= 0 ? nextMethod : source.length;
  const body = source.slice(start, end);

  // Must check lastInterimInterviewer (existing)
  assert.match(body, /lastInterimInterviewer/);
  // Must check lastInterimUser (new)
  assert.match(
    body,
    /lastInterimUser/,
    'flushInterimTranscript must also flush lastInterimUser, not just lastInterimInterviewer'
  );
  // And must null BOTH at the end
  const nullInterviewer = body.match(/lastInterimInterviewer\s*=\s*null/g) || [];
  const nullUser = body.match(/lastInterimUser\s*=\s*null/g) || [];
  assert.ok(nullInterviewer.length >= 1, 'must null out lastInterimInterviewer after flush');
  assert.ok(nullUser.length >= 1, 'must null out lastInterimUser after flush');
});
