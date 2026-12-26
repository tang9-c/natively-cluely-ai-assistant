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

test('revoking cloud embeddings blocks all consumers while a local probe is still pending', async t => {
  const probe = Promise.withResolvers();
  const sent = [];
  class LocalEmbeddingProvider {
    name = 'local';
    dimensions = 2;
    space = 'local:test:2';
    async isAvailable() { return probe.promise; }
    async embedQuery() { return [1, 0]; }
  }
  const { EmbeddingPipeline } = loadReplyModule('electron/rag/EmbeddingPipeline.ts', {
    './providers/LocalEmbeddingProvider': { LocalEmbeddingProvider },
  });
  const pipeline = new EmbeddingPipeline({ prepare: () => ({ get() {}, run() {} }) },
    { getIncompatibleSpaceCount: () => 0 });
  t.after(() => pipeline.dispose());
  const submit = async text => { sent.push(text); return [0, 1]; };
  pipeline.provider = { name: 'qcloud', embed: submit, embedBatch: submit, embedQuery: submit };
  assert.deepEqual(await pipeline.getEmbedding('before'), [0, 1]);
  const switching = pipeline.configure({ providerDataScopes: { embeddings: false } });
  const results = await Promise.allSettled([
    pipeline.getEmbedding('live'), pipeline.getEmbeddingForQuery('query'), pipeline.getEmbeddings(['file']),
  ]);
  probe.resolve(true);
  await switching;
  assert.deepEqual(sent, ['before']);
  assert.deepEqual(results.map(r => r.reason?.name), Array(3).fill('ProviderScopeError'));
  assert.deepEqual(await pipeline.getEmbeddingForQuery('after'), [1, 0]);
});

test('revocation also stops cloud retries after a failed endpoint or batch response', async t => {
  const { EmbeddingPipeline } = loadReplyModule('electron/rag/EmbeddingPipeline.ts');
  const pipeline = new EmbeddingPipeline({}, {});
  t.after(() => pipeline.dispose());
  let calls = 0;
  const transport = { '../../llm/LlmHttpTransport': { llmFetch: async () => {
    calls++;
    pipeline.pendingConfig = { providerDataScopes: { embeddings: false } };
    return { ok: false, status: 400, text: async () => '' };
  } } };
  const { DoubaoEmbeddingProvider } = loadReplyModule('electron/rag/providers/DoubaoEmbeddingProvider.ts', transport);
  const { GeminiEmbeddingProvider } = loadReplyModule('electron/rag/providers/GeminiEmbeddingProvider.ts', transport);
  for (const [provider, method, input] of [
    [new DoubaoEmbeddingProvider('test', 'test'), 'getEmbedding', 'live'],
    [new DoubaoEmbeddingProvider('test', 'test'), 'getEmbeddingForQuery', 'query'],
    [new DoubaoEmbeddingProvider('test', 'test'), 'getEmbeddings', ['file']],
    [new GeminiEmbeddingProvider('test'), 'getEmbeddings', ['file']],
  ]) {
    calls = 0;
    pipeline.pendingConfig = {};
    pipeline.provider = provider;
    await assert.rejects(pipeline[method](input), { name: 'ProviderScopeError' });
    assert.equal(calls, 1);
  }
});

test('local document indexing yields to a query and can span multiple timeout windows', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1 });
  const pending = [];
  let loads = 0;
  const { EmbeddingPipeline } = loadReplyModule('electron/rag/EmbeddingPipeline.ts', {
    electron: { app: { getAppPath: () => '/app' } },
    'node:child_process': { fork() {
      loads++;
      const worker = new EventEmitter();
      worker.kill = () => {};
      worker.send = ({ id, texts }) => {
        const finish = () => worker.emit('message', { id, vectors: texts.map(text => [Number(text)]) });
        if (!texts.length) queueMicrotask(finish);
        else pending.push(() => { t.mock.timers.tick(texts.length * 500); finish(); });
      };
      return worker;
    } },
  });
  const pipeline = new EmbeddingPipeline({ prepare: () => ({ get() {}, run: () => ({ changes: 0 }) }) },
    { getIncompatibleSpaceCount: () => 0 });
  t.after(() => pipeline.dispose());
  await pipeline.initialize({});
  const texts = Array.from({ length: 90 }, (_, i) => String(i));
  const order = [];
  const indexing = pipeline.getEmbeddings(texts).then(v => { order.push('document'); return v; });
  await new Promise(setImmediate);
  const query = pipeline.getEmbeddingForQuery('101').then(v => { order.push('query'); return v; });
  const results = Promise.allSettled([indexing, query]);
  await new Promise(setImmediate);
  while (pending.length) {
    pending.shift()();
    await new Promise(setImmediate);
  }
  const [document, answer] = await results;
  assert.deepEqual(order, ['query', 'document']);
  assert.deepEqual(answer.value, [101]);
  assert.deepEqual(document.value, texts.map(Number).map(n => [n]));
  assert.equal(loads, 1);
});

test('a single failed or overdue job leaves other leases and their queries intact', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1 });
  const { LocalEmbeddingRuntime } = loadReplyModule('electron/rag/LocalEmbeddingRuntime.ts');
  const worker = new EventEmitter();
  const jobs = [];
  worker.kill = () => {};
  worker.send = ({ id, texts }) => {
    if (texts.length) jobs.push(vectors => worker.emit('message', { id, vectors }));
    else queueMicrotask(() => worker.emit('message', { id, vectors: [] }));
  };
  const runtime = new LocalEmbeddingRuntime(() => worker);
  const first = runtime.acquire('local', []), second = runtime.acquire('local', []);
  t.after(() => { first.release(); second.release(); });
  await first.warm();
  for (const timeout of [false, true]) {
    const failed = first.embedBatch(['bad']);
    t.mock.timers.tick(1000);
    const answer = second.embedBatch(['query']);
    if (timeout) t.mock.timers.tick(29_001);
    jobs.shift()();
    jobs.shift()([[1]]);
    await assert.rejects(failed);
    assert.deepEqual(await answer, [[1]]);
    assert.equal(second.isReady(), true);
  }
});
