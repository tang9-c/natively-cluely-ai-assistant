import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

test('TranscriptSegment and renderer payload carry speakerVerification metadata', () => {
  const base = read('electron/audio/BaseSTT.ts');
  const sharedTranscriptTypes = read('shared/transcriptIpc.ts');

  assert.match(base, /speakerVerification\?: SpeakerVerificationMetadata/);
  assert.match(base, /setSpeakerVerificationAnnotator/);
  assert.match(
    sharedTranscriptTypes,
    /speakerVerification\?: TranscriptSpeakerVerificationMetadata/,
  );
});

test('main forwards speakerVerification without changing channel speaker semantics', () => {
  const main = read('electron/main.ts');
  assert.match(main, /speakerVerification: segment\.speakerVerification/);
  assert.match(main, /speaker: speaker/);
  assert.doesNotMatch(main, /speaker:\s*segment\.speakerVerification/);
});

test('RestSTT verifies the uploaded 16k PCM only under the profile active when buffering began', async t => {
  const { RestSTT } = await import('../../../dist-electron/electron/audio/RestSTT.js');
  const { SpeakerVerificationAnnotator } = await import('../../../dist-electron/electron/services/speaker/SpeakerVerificationAnnotator.js');
  const stt = new RestSTT('groq', 'test');
  const finals = [];
  const lengths = [];
  let generation = 1;
  stt.setSpeakerVerificationAnnotator(new SpeakerVerificationAnnotator({
    getMode: () => 'local',
    getGeneration: () => generation,
    service: { verify: async samples => {
      lengths.push(samples.length);
      return { status: 'verified', speakerVerification: { isMe: true } };
    } },
  }));
  stt.on('transcript', segment => finals.push(segment));
  stt.uploadAudio = async () => '测试';
  stt.setSampleRate(48000);
  stt.start();
  t.after(() => stt.stop());
  const pcm = Buffer.alloc(48000 * 2 * 2, 32);
  stt.write(pcm);
  generation++;
  await stt.flushAndUpload('speech-ended');
  stt.write(pcm);
  await stt.flushAndUpload('speech-ended');
  assert.deepEqual(lengths, [32000]);
  assert.deepEqual(finals.map(item => item.speakerVerification?.isMe), [undefined, true]);
});

test('LocalSenseVoiceSTT attaches bounded final VAD speaker verification metadata', () => {
  const sense = read('electron/audio/sensevoice/LocalSenseVoiceSTT.ts');
  assert.match(sense, /pendingAudioByTaskId/);
  assert.match(sense, /const speakerVerification = await this\.annotateSpeaker\(message\.taskId\)/);
  assert.match(sense, /if \(speakerVerification\) segment\.speakerVerification = speakerVerification/);
  assert.match(sense, /return this\.speakerVerificationAnnotator\?\.annotate\(samples, pendingSegment\.generation\)/);
});

test('DatabaseManager persists speaker verification json with transcripts', () => {
  const db = read('electron/db/DatabaseManager.ts');
  assert.match(db, /speaker_verification_json TEXT/);
  assert.match(db, /JSON\.stringify\(segment\.speakerVerification/);
  assert.match(db, /speakerVerification: row\.speaker_verification_json/);
});

test('DatabaseManager persists explicit user speaker identity corrections separately from automatic verification', () => {
  const db = read('electron/db/DatabaseManager.ts');
  assert.match(db, /speaker_identity_correction_json TEXT/);
  assert.match(db, /JSON\.stringify\(segment\.speakerIdentityCorrection/);
  assert.match(db, /speakerIdentityCorrection: row\.speaker_identity_correction_json/);
});
