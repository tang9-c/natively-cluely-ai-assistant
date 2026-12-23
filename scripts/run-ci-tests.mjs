import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export function testFiles(suite) {
  const dirs = suite === 'node' ? ['scripts', 'src', 'tests'] : ['electron'];
  return dirs.flatMap(dir => readdirSync(join(root, dir), { recursive: true })
    .filter(file => file.endsWith('.test.mjs') && !file.split(/[\\/]/).includes('node_modules'))
    .filter(file => file.endsWith('.live.test.mjs') === (suite === 'live'))
    .map(file => join(dir, file))).sort();
}

function run(suite) {
  if (suite === 'live' && !(process.env.QCLOUD_LIVE_API_KEY?.trim() || process.env.NATIVELY_API_KEY?.trim())) {
    throw new Error('Live tests require QCLOUD_LIVE_API_KEY or NATIVELY_API_KEY');
  }
  const files = testFiles(suite);
  if (!files.length) throw new Error('Empty test suite: ' + suite);
  const node = suite === 'node';
  const binary = node ? process.execPath : createRequire(import.meta.url)('electron');
  const result = spawnSync(binary, [
    '--experimental-test-module-mocks', '--test', '--test-force-exit',
    ...(process.env.GITHUB_ACTIONS ? ['--test-reporter=tap'] : []),
    ...files,
  ], {
    cwd: root, stdio: 'inherit',
    env: node ? process.env : { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const suite = process.argv[2];
  if (suite === 'offline') {
    run('node');
    run('electron');
  } else if (['node', 'electron', 'live'].includes(suite)) {
    run(suite);
  } else {
    throw new Error('Expected offline, node, electron or live');
  }
}
