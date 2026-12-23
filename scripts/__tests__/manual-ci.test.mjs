import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { load } from 'js-yaml';
import { testFiles } from '../run-ci-tests.mjs';

const workflow = load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const { offline, live } = workflow.jobs;

test('full CI is manual, read-only and isolates opt-in live credentials', () => {
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.equal(workflow.on.workflow_dispatch.inputs.run_live_tests.default, false);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.equal(live.if, 'inputs.run_live_tests');
  assert.doesNotMatch(JSON.stringify(offline), /secrets\./);
  assert.match(live.steps[0].run, /Missing QCLOUD_LIVE_API_KEY/);
  assert.match(live.steps[0].run, /Missing DOUBAO_AUC_API_KEY/);
  assert.equal(offline.strategy['fail-fast'], false);
  assert.ok(offline.steps.some(step => step.run?.includes('playwright install chromium')
    && step.if.includes("'node'") && step.if.includes("'browser'")));
});

test('offline suites keep live tests out and choose the right runtime', () => {
  const node = testFiles('node');
  const electron = testFiles('electron');
  const liveFiles = testFiles('live');
  assert.ok(node.includes(join('scripts', '__tests__', 'PackagingFootprint.test.mjs')));
  assert.ok(node.includes(join('src', 'components', '__tests__', 'MeetingDetailsFollowUpCopy.test.mjs')));
  assert.ok(electron.includes(join('electron', 'services', '__tests__', 'MeetingPersistenceRace.test.mjs')));
  assert.ok(liveFiles.some(file => file.endsWith('QCloudMeetingChat.live.test.mjs')));
  assert.ok(liveFiles.every(file => file.endsWith('.live.test.mjs')));
  assert.ok([...node, ...electron].every(file => !file.endsWith('.live.test.mjs')));
});

test('missing credentials stop live tests before any provider call', () => {
  const result = spawnSync(process.execPath, ['scripts/run-ci-tests.mjs', 'live'], {
    encoding: 'utf8', env: { ...process.env, QCLOUD_LIVE_API_KEY: '', NATIVELY_API_KEY: '' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Live tests require QCLOUD_LIVE_API_KEY/);
});

test('public CI preserves a failed exit and location without logging test data', () => {
  const result = spawnSync('bash', ['scripts/ci-summary.sh', 'bash', '-c',
    "echo 'PRIVATE_FIXTURE'; echo '  location: src/example.test.mjs:7:2'; echo '# fail 1'; exit 9",
  ], { encoding: 'utf8' });
  assert.equal(result.status, 9);
  assert.match(result.stdout, /src\/example.test.mjs:7:2/);
  assert.match(result.stdout, /# fail 1/);
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_FIXTURE/);
});
