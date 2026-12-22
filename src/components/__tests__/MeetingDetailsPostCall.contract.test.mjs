import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const sourcePath = path.resolve(process.cwd(), 'src/components/MeetingDetails.tsx');
const source = fs.readFileSync(sourcePath, 'utf8');
const transcriptRowSource = fs.readFileSync(
  path.resolve(process.cwd(), 'src/components/meeting/TranscriptRow.tsx'),
  'utf8',
);
const meetingTypes = fs.readFileSync(path.resolve(process.cwd(), 'shared/meetingEdits.ts'), 'utf8');

test('MeetingDetails renders decisions and open questions as separate editable lists', () => {
  assert.match(source, /\[[^\]]*'decisions',\s*'openQuestions'\s*\] as const\)\.map\(field =>/);
  assert.match(source, /<section key=\{field\}/);
  assert.match(source, /field === 'decisions' \? '决策项' : '待确认事项'/);
  assert.match(source, /meeting\.detailedSummary\?\.\[field\]\?\.map\(/);
  assert.match(source, /updateList\(field, index, text\)/);
});

test('MeetingDetails keeps empty coaching and follow-up sections hidden', () => {
  assert.match(source, /visibleCoachingInsights\.length > 0/);
  assert.match(source, /visibleFollowUpDraft/);
});

test('MeetingDetails copies saved minutes through the revision-checked share action', () => {
  // MeetingShareService tests cover the public fields and private content filtering.
  assert.match(source, /handleShare\('copy'\)[^>]*>复制纪要/);
  const share = source.slice(source.indexOf('const handleShare'), source.indexOf('const handleCopyFollowUpDraft'));
  assert.match(share, /if \(!await controller\.flush\(\)\) return;\s*const saved = controller\.snapshot\(\)\.meeting/);
  assert.match(share, /const revision = saved\.editState\?\.meetingRevision \?\? 0/);
  assert.match(share, /action === 'copy'\s*\? await window\.electronAPI\.copyMeetingMinutes\(saved\.id, revision\)/);
});

test('MeetingDetails names the AI assistance tab, copy action and empty state', () => {
  assert.match(source, /key: 'usage', label: 'AI 辅助记录'/);
  assert.match(source, /复制 AI 辅助记录/);
  assert.match(source, /本次会议没有记录到 AI 建议或问答。/);
});

test('MeetingDetails uses the resolved speaker label for transcript rows, copy and skills', () => {
  const speakerLabel = /const speaker = resolveSpeakerIdentity\(t\)\.label/;
  const skill = source.slice(source.indexOf('const formatTranscriptForSkill'), source.indexOf('const parentPathOf'));
  const copy = source.slice(source.indexOf('const handleCopy ='), source.indexOf('const handleRunTranscriptSkill'));
  assert.match(skill, speakerLabel);
  assert.match(copy, speakerLabel);
  assert.match(transcriptRowSource, /resolveSpeakerIdentity\(entry\)\.label/);
  assert.match(transcriptRowSource, /<SpeakerIdentityMenu segment=\{entry\}/);
});

test('MeetingDetails filters legacy English post-call enhancements from saved summaries', () => {
  assert.match(source, /LEGACY_ENGLISH_FOLLOW_UP_PATTERN/);
  assert.match(source, /LEGACY_ENGLISH_COACHING_PATTERN/);
  assert.match(source, /getVisibleCoachingInsights/);
  assert.match(source, /getVisibleFollowUpDraft/);
  assert.doesNotMatch(source, /meeting\.detailedSummary\.coachingInsights\.map\(insight/);
  assert.doesNotMatch(source, /<pre[\s\S]*meeting\.detailedSummary\.followUpDraft/);
});

test('MeetingDetails shows the exact failed cloud summary notice only in the summary tab', () => {
  const summaryTabBlock = source.slice(
    source.indexOf("{activeTab === 'summary' && ("),
    source.indexOf("{activeTab === 'transcript' && ("),
  );

  assert.match(
    summaryTabBlock,
    /meeting\.detailedSummary\?\.generationStatus === 'failed'/,
  );
  assert.match(summaryTabBlock, /云端摘要暂时生成失败，会议转录已保存。/);
});

test('Meeting detailed summary types include the cloud summary generation status', () => {
  const generationStatusType = /generationStatus\?:\s*'success'\s*\|\s*'failed'/;

  assert.match(meetingTypes, generationStatusType);
});

test('MeetingDetails delegates transcript DOM rendering without truncating full-data consumers', () => {
  assert.match(
    source,
    /useMemo\(\s*\(\) => buildVisibleTranscriptRows\(meeting\.transcript\)/,
  );
  assert.match(source, /<TranscriptVirtualList/);
  assert.match(source, /meetingId=\{meeting\.id\}/);
  assert.doesNotMatch(source, /console\.log\('Raw Transcript:'/);
  assert.doesNotMatch(source, /console\.log\('Filtered Transcript:'/);
  assert.match(source, /meeting\.transcript\.map\(t =>/);
  assert.match(source, /transcript: meeting\.transcript/);
  assert.match(source, /formatTranscriptForSkill\(meeting\.transcript\)/);
});
