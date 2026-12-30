import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/hooks/useOnboarding.ts'), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const loadDependency = name => name === '../../shared/onboarding' ? require('../../../dist-electron/shared/onboarding.js') : require(name);
const module = { exports: {} }; new Function('require', 'module', 'exports', compiled)(loadDependency, module, module.exports);
const { acceptOnboardingSnapshot, resolveOnboardingLeave } = module.exports;
test('renderer rejects older and duplicate state revisions, new hook instance accepts a restarted process baseline', () => {
  const current = { stateRevision: 8, progress: { lastStep: 'speech' } };
  assert.equal(acceptOnboardingSnapshot(current, { stateRevision: 7 }), current);
  assert.equal(acceptOnboardingSnapshot(current, { stateRevision: 8 }), current);
  const next = { stateRevision: 9 }; assert.equal(acceptOnboardingSnapshot(current, next), next);
  const restarted = { stateRevision: 1 }; assert.equal(acceptOnboardingSnapshot(null, restarted), restarted);
});
test('dirty navigation only leaves after successful save or explicit discard; failed/thrown save and stay retain form', async () => {
  let saves = 0, discarded = 0; const guard = { isDirty: () => true, save: async () => { saves++; return false; }, discard: () => discarded++ };
  assert.equal(await resolveOnboardingLeave('save', guard), false);
  guard.save = async () => { throw new Error('private credential'); }; assert.equal(await resolveOnboardingLeave('save', guard), false);
  assert.equal(await resolveOnboardingLeave('stay', guard), false); assert.equal(discarded, 0);
  assert.equal(await resolveOnboardingLeave('discard', guard), true); assert.equal(discarded, 1);
  guard.save = async () => { saves++; return true; }; assert.equal(await resolveOnboardingLeave('save', guard), true); assert.equal(saves, 2);
});

async function initializeHook(state, openDuringLoad = false) {
  const values = []; let stateIndex = 0, effect, receiveState, receiveOpen, resolveGet;
  const react = { useState: initial => { const i = stateIndex++; values[i] = initial; return [initial, value => { values[i] = value; }]; },
    useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => { effect = fn; } };
  const api = {
    onOnboardingStateChanged: fn => { receiveState = fn; return () => {}; },
    onOpenOnboarding: fn => { receiveOpen = fn; return () => {}; },
    getOnboardingState: () => new Promise(resolve => { resolveGet = resolve; }),
    updateOnboardingProgress: async () => ({ success: true, snapshot: state }),
  };
  const isolated = { exports: {} };
  new Function('require', 'module', 'exports', 'window', 'localStorage', compiled)(
    name => name === 'react' ? react : loadDependency(name), isolated, isolated.exports,
    { electronAPI: api, addEventListener() {}, removeEventListener() {} }, { getItem: () => null });
  const hook = isolated.exports.useOnboarding(true); const cleanup = effect();
  receiveState(state); if (openDuringLoad) receiveOpen({ step: 'ai' });
  await new Promise(setImmediate);
  resolveGet({ success: true, snapshot: state }); await new Promise(setImmediate);
  cleanup();
  return { values, hook, api };
}

test('open requested during initial snapshot refresh is retained even after a state broadcast', async () => {
  const { values } = await initializeHook({ stateRevision: 1, progress: { origin: 'existing', lastStep: 'overview' }, meeting: { phase: 'idle', isActive: false } }, true);
  assert.equal(values[3], true);
});

function freshState(configured, progress = {}) {
  return {
    stateRevision: 1, meeting: { phase: 'idle', isActive: false }, downloads: [],
    progress: { origin: 'fresh', lastStep: 'overview', configRevision: { ai: 0, stt: 0 }, validationReceipts: {}, ...progress },
    checks: { microphone: { status: 'verified' }, inputDevice: { status: 'verified' }, systemAudio: { status: 'pending_runtime' },
      ai: { status: 'missing', configured }, stt: { status: 'missing', configured } },
  };
}
test('fresh launcher only auto-opens for missing setup before the first meeting', async () => {
  assert.deepEqual((await initializeHook(freshState(false))).values.slice(3, 5), [true, true]);
  assert.deepEqual((await initializeHook(freshState(true))).values.slice(3, 5), [false, false]);
  assert.deepEqual((await initializeHook(freshState(false, { firstMeetingEnteredAt: 1 }))).values.slice(3, 5), [false, false]);
  assert.deepEqual((await initializeHook(freshState(true), true)).values.slice(3, 5), [true, false]);
});
for (const action of ['begin', 'defer']) test('failed progress write returns to launcher with warning on ' + action, async () => {
  const { values, api, hook } = await initializeHook(freshState(false));
  api.updateOnboardingProgress = async () => ({ success: false, errorCode: 'storage_failed' });
  await hook[action]();
  assert.deepEqual(values.slice(3, 5), [false, false]);
  assert.match(values[2], /未能读取或保存/);
});

test('deferral closes immediately, even with a pending IPC, and reports late failure', async () => {
  const { values, api, hook } = await initializeHook(freshState(false));
  let resolveWrite;
  api.updateOnboardingProgress = () => new Promise(resolve => { resolveWrite = resolve; });
  const leaving = hook.defer();
  assert.deepEqual(values.slice(3, 5), [false, false]);
  assert.equal(values[5], false, 'background save must not disable controls');
  assert.equal(await leaving, true);
  resolveWrite({ success: false, errorCode: 'storage_failed' });
  await new Promise(setImmediate);
  assert.match(values[2], /未能读取或保存/);
});

function loadFlow(useEffect = () => {}) {
  const flow = fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/components/onboarding/OnboardingFlow.tsx'), 'utf8');
  const code = ts.transpileModule(flow, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const component = { exports: {} };
  const react = { useState: initial => [initial, () => {}], useRef: current => ({ current }), useEffect };
  const deps = {
    react, 'react/jsx-runtime': require('react/jsx-runtime'),
    '../../../shared/onboarding': loadDependency('../../shared/onboarding'),
    '../../utils/settingsDisplay': { getMeetingRetentionLabel: () => '' },
    './PreparationOverview': { onboardingLabels: {} },
  };
  new Function('require', 'module', 'exports', code)(name => deps[name] ?? {}, component, component.exports);
  return component.exports.default;
}

function nodes(item) {
  if (Array.isArray(item)) return item.flatMap(nodes);
  return item?.props ? [item, ...nodes(item.props.children)] : [];
}

test('a step received before navigation settles focuses its heading after the form unlocks', () => {
  const effects = [], previous = [], focused = [];
  const flow = loadFlow((run, deps) => effects.push({ run, deps }));
  function render(lastStep, pending) {
    effects.length = 0;
    const snapshot = { ...freshState(false, { lastStep }), devices: {} };
    const main = nodes(flow({ snapshot, pending })).find(node => node.type === 'main');
    main.props.ref.current = { querySelector: () => ({ focus: () => focused.push(lastStep) }) };
    effects.forEach(({ run, deps }, i) => {
      if (deps.includes(lastStep) && deps.some((value, j) => value !== previous[i]?.[j])) run();
      previous[i] = deps;
    });
  }
  render('ai', false);
  render('speech', true);
  assert.deepEqual(focused, ['ai']);
  render('speech', false);
  assert.deepEqual(focused, ['ai', 'speech']);
});

test('navigation locks only editable steps until it settles and always leaves dismissal available', () => {
  const flow = loadFlow();
  for (const lastStep of ['permissions', 'speech', 'ai', 'ready']) {
    const snapshot = { ...freshState(false, { lastStep }), devices: {} };
    for (const pending of [false, true]) {
      const tree = nodes(flow({ snapshot, pending, saving: false }));
      const main = tree.find(node => node.type === 'main');
      const exit = tree.find(node => node.props.children === '稍后继续');
      assert.equal(!!main.props.inert, pending && lastStep !== 'ready', lastStep);
      assert.equal(exit.props.disabled, false);
    }
  }
});

test('pending navigation cannot disable exit choices or Escape, but active form saving prevents duplicates', () => {
  const flow = loadFlow();
  const snapshot = { ...freshState(false, { lastStep: 'ai' }), devices: {} };
  for (const saving of [false, true]) {
    const choices = [];
    const root = flow({ snapshot, pending: true, saving, confirmLeave: true, onResolveLeave: choice => choices.push(choice) });
    const dialog = nodes(root).find(node => node.props.role === 'alertdialog');
    const buttons = nodes(dialog).filter(node => node.type === 'button');
    assert.equal(buttons.length, 3);
    for (const button of buttons) assert.equal(button.props.disabled, saving);
    dialog.props.onKeyDown({ key: 'Escape', preventDefault() {} });
    assert.deepEqual(choices, saving ? [] : ['stay']);
  }
});

test('summary calls the meeting entry once even with missing services, denied scope or an active download', async () => {
  const flow = loadFlow();
  function primary(node) {
    if (Array.isArray(node)) return node.map(primary).find(Boolean);
    if (node?.props) return node.props['data-testid'] === 'onboarding-primary' ? node.props : primary(node.props.children);
  }
  for (const scenario of ['missing', 'scope_denied', 'download', 'permission_denied']) {
    const snapshot = freshState(scenario !== 'missing', { lastStep: 'ready' });
    snapshot.devices = {};
    if (scenario === 'scope_denied') snapshot.checks.ai.errorCode = scenario;
    if (scenario === 'permission_denied') snapshot.checks.microphone = { status: 'failed', errorCode: scenario };
    if (scenario === 'download') {
      snapshot.checks.stt.modelId = 'local';
      snapshot.downloads = [{ modelId: 'local', status: 'running' }];
    }
    let starts = 0;
    const button = primary(flow({ snapshot, pending: scenario === 'download',
      onNavigate: () => assert.fail('unexpected redirect: ' + scenario),
      onStartMeeting: async () => { starts++; return { success: true }; } }));
    assert.equal(button.disabled, false);
    button.onClick(); button.onClick();
    assert.equal(starts, 1, scenario);
  }
});

for (const step of ['welcome', 'ready']) test('late navigation cannot reopen a dismissed ' + step, async () => {
  const { values, api, hook } = await initializeHook(freshState(false));
  let finish;
  api.updateOnboardingProgress = input => input.type === 'defer'
    ? Promise.resolve({ success: true, snapshot: freshState(false) })
    : new Promise(resolve => { finish = resolve; });
  const navigation = step === 'welcome' ? hook.begin() : hook.navigate('ready');
  await hook.defer();
  finish({ success: true, snapshot: freshState(false) });
  await navigation;
  assert.deepEqual(values.slice(3, 5), [false, false]);
});

test('stalled form save unlocks discard, and a late success cannot reopen the wizard', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { hook, values } = await initializeHook(freshState(false), true);
  let finish, discarded = 0, signal;
  hook.registerFormGuard({ isDirty: () => true, save: abort => new Promise(resolve => { signal = abort; finish = resolve; }), discard: () => discarded++ });
  await hook.defer();
  const saving = hook.resolveLeave('save');
  assert.equal(values[8], true);
  t.mock.timers.tick(10000);
  await new Promise(setImmediate);
  assert.equal(values[8], false);
  assert.equal(values[5], false);
  assert.equal(values[7], true);
  await saving;
  assert.equal(signal.aborted, true);
  assert.match(values[2], /未能确认保存结果/);
  await hook.resolveLeave('discard');
  finish(true);
  await new Promise(setImmediate);
  assert.equal(discarded, 1);
  assert.equal(values[3], false);
});

test('device guard persists the selection and exits while its passive refresh is still pending', async () => {
  const snapshot = freshState(false, { lastStep: 'permissions' });
  const { hook, values } = await initializeHook(snapshot, true);
  const file = path.resolve(import.meta.dirname, '../../../src/components/onboarding/PermissionsStep.tsx');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const component = { exports: {} }, storage = new Map(), effects = [], fields = [];
  let index, finish;
  const react = {
    useEffect: effect => effects.push(effect), useCallback: fn => fn, useRef: current => ({ current }),
    useState: initial => {
      const i = index++;
      if (!(i in fields)) fields[i] = initial;
      return [fields[i], value => { fields[i] = value; }];
    },
  };
  const deps = { react, 'react/jsx-runtime': require('react/jsx-runtime'),
    '../../utils/settingsDisplay': { getAudioDeviceOptions: () => [] } };
  new Function('require', 'module', 'exports', 'window', 'localStorage', code)(
    name => deps[name] ?? {}, component, component.exports, { electronAPI: {} },
    { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) });
  const render = () => {
    index = 0; effects.length = 0;
    component.exports.default({ snapshot, registerFormGuard: hook.registerFormGuard,
      refresh: () => new Promise(resolve => { finish = resolve; }) });
    effects.at(-1)(); // Register the current form guard without opening native devices.
  };
  render();
  fields[2] = 'new-input'; fields[3] = 'new-output';
  render();
  await hook.defer();
  assert.equal(values[7], true);
  const leaving = hook.resolveLeave('save');
  await new Promise(setImmediate);
  assert.equal(storage.get('preferredInputDeviceId'), 'new-input');
  assert.equal(storage.get('preferredOutputDeviceId'), 'new-output');
  assert.equal(values[3], false);
  assert.equal(values[7], false);
  finish({ success: true, snapshot });
  await leaving;
});

test('discard exits during a stalled navigation and ignores its late failure', async () => {
  const { hook, api, values } = await initializeHook(freshState(false), true);
  let dirty = false, finish, discarded = 0;
  hook.registerFormGuard({ isDirty: () => dirty, save: async () => true, discard: () => discarded++ });
  api.updateOnboardingProgress = input => input.type === 'defer'
    ? Promise.resolve({ success: true, snapshot: freshState(false) })
    : new Promise(resolve => { finish = resolve; });
  const navigation = hook.navigate('speech');
  dirty = true;
  await hook.defer();
  assert.equal(values[7], true);
  assert.equal(values[5], false);
  await hook.resolveLeave('discard');
  assert.equal(discarded, 1);
  assert.equal(values[3], false);
  finish({ success: false, errorCode: 'storage_failed' });
  await navigation;
  assert.equal(values[2], null);
});
test('only retrying the failed dismissal clears its warning, not a late or newer passive read', async () => {
  const state = freshState(false);
  const { hook, api, values } = await initializeHook(state, true);
  let finish;
  api.getOnboardingState = () => new Promise(resolve => { finish = resolve; });
  const read = hook.refresh();
  const writes = [];
  api.updateOnboardingProgress = async input => {
    writes.push(input.type);
    return writes.length === 1 ? { success: false, errorCode: 'storage_failed' }
      : { success: true, snapshot: { ...state, stateRevision: 3 } };
  };
  await hook.defer();
  await new Promise(setImmediate);
  assert.match(values[2], /未能读取或保存/);
  finish({ success: true, snapshot: state });
  await read;
  api.getOnboardingState = async () => ({ success: true, snapshot: { ...state, stateRevision: 2 } });
  await hook.refresh();
  assert.match(values[2], /未能读取或保存/);
  hook.retry();
  await new Promise(setImmediate);
  assert.deepEqual(writes, ['defer', 'defer']);
  assert.equal(values[2], null);
  assert.equal(values[3], false);
});
