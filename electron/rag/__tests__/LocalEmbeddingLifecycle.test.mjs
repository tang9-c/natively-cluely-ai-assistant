import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { loadReplyModule } from '../../services/__tests__/helpers/realtimeReplyRuntime.mjs';

test('the Node worker warms without Electron and drains native cleanup on IPC disconnect', async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { loadReplyModule } from './electron/services/__tests__/helpers/realtimeReplyRuntime.mjs';
    loadReplyModule('electron/rag/localEmbeddingWorker.ts', {
      get electron() { throw new Error('Electron is absent from the packaged Node runtime'); }
    });
    process.exitCode = 1;
    process.once('beforeExit', () => { process.exitCode = 0; });
  `], {
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    timeout: 10000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CUEUP_TEST_LOCAL_EMBEDDING_AVAILABLE: '1' },
  });
  let response;
  child.once('message', message => { response = message; child.disconnect(); });
  child.send({ id: 1, candidates: [], texts: [] });
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.deepEqual(response, { id: 1, vectors: [] });
});

test('a failed reconfiguration keeps the active local lease usable after cooldown', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  const previous = process.env.CUEUP_TEST_LOCAL_EMBEDDING_AVAILABLE;
  delete process.env.CUEUP_TEST_LOCAL_EMBEDDING_AVAILABLE;
  t.after(() => { if (previous !== undefined) process.env.CUEUP_TEST_LOCAL_EMBEDDING_AVAILABLE = previous; });
  let worker;
  const { EmbeddingPipeline } = loadReplyModule('electron/rag/EmbeddingPipeline.ts', {
    electron: { app: { getAppPath: () => '/app' } },
    'node:child_process': { fork() {
      worker = new EventEmitter();
      worker.kill = () => {};
      worker.send = ({ id, texts }) => queueMicrotask(() =>
        worker.emit('message', { id, vectors: texts.map(() => [1, 0]) }));
      return worker;
    } },
    './providers/OllamaEmbeddingProvider': {
      OllamaEmbeddingProvider: class { name = 'ollama'; async isAvailable() { return false; } },
    },
  });
  const db = { prepare: () => ({ get() {}, run: () => ({ changes: 0 }) }) };
  const pipeline = new EmbeddingPipeline(db, { getIncompatibleSpaceCount: () => 0 });
  t.after(() => pipeline.dispose());
  await pipeline.initialize({ ollamaUrl: 'http://localhost:11434' });
  worker.emit('exit', 1);
  await assert.rejects(pipeline.configure({}), /No embedding provider/);
  await assert.rejects(pipeline.getEmbeddingForQuery('during cooldown'), /offline/);
  t.mock.timers.tick(30_001);
  assert.deepEqual(await pipeline.getEmbeddingForQuery('after cooldown'), [1, 0]);
});
