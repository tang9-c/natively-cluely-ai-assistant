import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(file, dependencies) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, id => dependencies[id]);
  return exports;
}

const credentials = {
  getDoubaoApiKey: () => undefined,
  getDoubaoLlmApiKey: () => 'llm-only',
  getNativelyApiKey: () => 'test',
  getOpenaiApiKey: () => undefined,
  getGeminiApiKey: () => undefined,
  getClaudeApiKey: () => undefined,
  getGroqApiKey: () => undefined,
  getAllCredentials: () => ({}),
  getCustomProviders: () => [],
};
const { buildVisionProviders } = load('../screen/VisionProviderRegistry.ts', {
  '../../llm/DoubaoModelConstants': load('../../llm/DoubaoModelConstants.ts', {}),
  '../CredentialsManager': { CredentialsManager: { getInstance: () => credentials } },
});
const inputs = { mode: 'vision_first', localOnly: false, scopeAllowsScreenshots: true };

test('processing startup connects the active helper to vision before the first screenshot', async () => {
  class LLMHelper {
    initModelVersionManager() { globalThis.__nativelyGetLLMHelper = () => this; }
    runVisionRequest(...args) { return args; }
  }
  const { ProcessingHelper } = load('../../ProcessingHelper.ts', {
    electron: { app: { isPackaged: true } }, './LLMHelper': { LLMHelper },
  });
  const previous = globalThis.__nativelyGetLLMHelper;
  try {
    const processing = new ProcessingHelper({});
    assert.equal(globalThis.__nativelyGetLLMHelper?.(), processing.getLLMHelper());
    const provider = buildVisionProviders(inputs).find(p => p.id === 'natively');
    const signal = new AbortController().signal;
    const result = await provider.invoke({ optimized: { path: 'fixture.png' }, userPrompt: 'q', systemPrompt: 's', signal });
    assert.deepEqual(result, ['natively', 'q', 's', 'fixture.png', signal]);
    assert.equal(result[4], signal);
  } finally {
    if (previous) globalThis.__nativelyGetLLMHelper = previous;
    else delete globalThis.__nativelyGetLLMHelper;
  }
});

test('Doubao vision uses the LLM credential independently of the speech credential', t => {
  const doubao = () => buildVisionProviders(inputs).find(p => p.id === 'doubao');
  assert.equal(doubao().isConfigured, true);
  assert.equal(doubao().modelId, 'doubao-seed-2-0-lite-260428');
  t.mock.method(credentials, 'getDoubaoLlmApiKey', () => undefined);
  t.mock.method(credentials, 'getDoubaoApiKey', () => 'speech-only');
  assert.equal(doubao().isConfigured, false);
});

test('local-only policy excludes cloud vision even in vision_first mode', () => {
  assert.ok(buildVisionProviders({ ...inputs, localOnly: true }).every(p => p.isLocal));
});
