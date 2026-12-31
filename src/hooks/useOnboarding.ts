import { useCallback, useEffect, useRef, useState } from 'react';
import { deriveFirstRunStartDecision } from '../../shared/onboarding';
import type { OnboardingProgressAction, OnboardingSnapshot, OnboardingStep, OnboardingStateResult } from '../../shared/onboarding';
export interface OnboardingFormGuard { isDirty(): boolean; save(signal?: AbortSignal): Promise<boolean>; discard(): void; saveError?: string }
export async function resolveOnboardingLeave(choice: 'save' | 'discard' | 'stay', guard?: OnboardingFormGuard): Promise<boolean> {
  if (choice === 'stay') return false;
  if (!guard || !guard.isDirty()) return true;
  if (choice === 'discard') { guard.discard(); return true; }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<boolean>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(false); }, 8000);
    });
    return await Promise.race([guard.save(controller.signal), timeout]);
  } catch { return false; }
  finally { clearTimeout(timer); }
}
export function acceptOnboardingSnapshot(current: OnboardingSnapshot | null, incoming: OnboardingSnapshot): OnboardingSnapshot {
  return !current || incoming.stateRevision > current.stateRevision ? incoming : current;
}
const messages: Record<string, string> = {
  schema_unsupported: '初始设置版本较新，可继续使用应用。', storage_failed: '未能读取或保存设置进度，请重试。',
  forbidden: '此窗口无法修改设置进度。', invalid_request: '设置信息已变化，请刷新后重试。', busy: '会议或设备正在使用中，请稍后重试。',
};
function diagnosticMessage(snapshot: OnboardingSnapshot): string | null {
  return snapshot.diagnostics?.length ? '部分设置信息未能读取或保存，会议仍按实际状态运行。请重试检查。' : null;
}
function savedSelection() {
  return { inputDeviceId: localStorage.getItem('preferredInputDeviceId') || undefined,
    outputDeviceId: localStorage.getItem('preferredOutputDeviceId') || undefined };
}
export function useOnboarding(enabled: boolean) {
  const [snapshot, setSnapshot] = useState<OnboardingSnapshot | null>(null);
  const snapshotRef = useRef<OnboardingSnapshot | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'unsupported'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [showWelcome, setShowWelcome] = useState(false);
  const [pending, setPending] = useState(false);
  const [retryVersion, setRetryVersion] = useState(0);
  const guard = useRef<OnboardingFormGuard | undefined>(undefined);
  const resolvingLeave = useRef(false);
  const pendingLeave = useRef<(() => Promise<boolean>) | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saving, setSaving] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const failedWrite = useRef<OnboardingProgressAction | null>(null);
  const navigationId = useRef(0);
  const deferId = useRef(0);
  const initialized = useRef(false);
  const incomingOpen = useRef<{ step?: OnboardingStep } | null>(null);
  const openHandler = useRef<(input: { step?: OnboardingStep }) => void>(() => {});
  const accept = useCallback((incoming: OnboardingSnapshot) => {
    const previous = snapshotRef.current;
    const next = acceptOnboardingSnapshot(previous, incoming);
    if (next !== snapshotRef.current) {
      snapshotRef.current = next; setSnapshot(next);
      if (next.meeting.phase === 'failed' && (previous?.meeting.phase !== 'failed' || previous.meeting.generation !== next.meeting.generation)) { setIsOpen(false); setShowWelcome(false); }
      setReadError(diagnosticMessage(next));
    }
  }, []);
  const applyResult = useCallback((result: OnboardingStateResult): boolean => {
    if (result.success) {
      if (result.snapshot.stateRevision === snapshotRef.current?.stateRevision) setReadError(diagnosticMessage(result.snapshot));
      else accept(result.snapshot);
      return true;
    }
    setReadError(messages[result.errorCode] ?? '未能更新设置状态，请重试。');
    if (result.errorCode === 'schema_unsupported') setStatus('unsupported');
    return false;
  }, [accept]);
  const action = useCallback(async (input: OnboardingProgressAction): Promise<boolean> => {
    const request = input.type === 'defer' ? deferId : navigationId;
    const id = ++request.current;
    if (input.type !== 'defer') setPending(true);
    let result: OnboardingStateResult;
    try { result = await window.electronAPI.updateOnboardingProgress(input); }
    catch { result = { success: false, errorCode: 'storage_failed', messageKey: 'onboarding.storage_failed' }; }
    if (id !== request.current) return false;
    if (input.type !== 'defer') setPending(false);
    if (!result.success) {
      if (input.type === 'defer' || failedWrite.current?.type !== 'defer') {
        failedWrite.current = input;
        setError(messages[result.errorCode] ?? '未能更新设置状态，请重试。');
      }
      if (result.errorCode === 'schema_unsupported') setStatus('unsupported');
      return false;
    }
    if (!failedWrite.current || failedWrite.current.type === input.type) {
      failedWrite.current = null;
      setError(null);
    }
    accept(result.snapshot);
    return true;
  }, [accept]);
  const refresh = useCallback(async (): Promise<OnboardingStateResult> => {
    try { const result = await window.electronAPI.getOnboardingState(savedSelection()); applyResult(result); return result; }
    catch { const result = { success: false as const, errorCode: 'storage_failed' as const, messageKey: 'onboarding.storage_failed' }; applyResult(result); return result; }
  }, [applyResult]);
  const leave = useCallback(async (operation: () => Promise<boolean>): Promise<boolean> => {
    if (guard.current?.isDirty()) { pendingLeave.current = operation; setConfirmLeave(true); return false; }
    return operation();
  }, []);
  const navigate = useCallback((step: OnboardingStep) => leave(async () => {
    if (!await action({ type: 'navigate', step })) return false;
    setShowWelcome(false); setIsOpen(true); return true;
  }), [action, leave]);
  const open = useCallback((input: { step?: OnboardingStep } = {}) => {
    if (!initialized.current || !snapshotRef.current) { incomingOpen.current = input; return; }
    void navigate(input.step ?? snapshotRef.current.progress.lastStep);
  }, [navigate]);
  openHandler.current = open;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    initialized.current = false;
    setStatus('loading');
    const api = window.electronAPI;
    if (!api?.getOnboardingState) { setStatus('error'); setReadError('无法读取设置状态，请重新打开应用。'); return; }
    // Subscribe first: initialization and snapshot refresh both broadcast state.
    const unsubscribe = api.onOnboardingStateChanged(accept);
    const unsubscribeOpen = api.onOpenOnboarding(input => openHandler.current(input));
    const initialize = async () => {
      try {
        let result = await api.getOnboardingState(savedSelection());
        if (!result.success && result.errorCode === 'initialization_required') {
          result = await api.updateOnboardingProgress({ type: 'initialize',
            legacySeenStartup: localStorage.getItem('natively_seen_startup_v1') === 'true',
            legacyPermissionsShown: !!localStorage.getItem('natively_perms_shown_v1') });
          if (result.success) result = await api.getOnboardingState(savedSelection());
        }
        if (cancelled) return;
        if (!applyResult(result)) { if (result.success || result.errorCode !== 'schema_unsupported') setStatus('error'); return; }
        const state = snapshotRef.current!;
        initialized.current = true;
        setStatus('ready');
        if (incomingOpen.current) {
          const input = incomingOpen.current; incomingOpen.current = null; openHandler.current(input);
        } else {
          const fresh = state.progress.origin === 'fresh' && state.progress.configurationCompletedAt === undefined && state.progress.deferredAt === undefined
            && !deriveFirstRunStartDecision(state).allowed;
          setIsOpen(fresh);
          setShowWelcome(fresh && state.progress.lastStep === 'overview' && localStorage.getItem('natively_seen_startup_v1') !== 'true');
        }
      } catch { if (!cancelled) { setReadError(messages.storage_failed); setStatus('error'); } }
    };
    void initialize();
    const refresh = () => { void api.getOnboardingState(savedSelection()).then(result => { if (!cancelled) applyResult(result); }).catch(() => { if (!cancelled) setReadError(messages.storage_failed); }); };
    window.addEventListener('focus', refresh);
    return () => { cancelled = true; unsubscribe(); unsubscribeOpen(); window.removeEventListener('focus', refresh); };
  }, [enabled, retryVersion, accept, applyResult]);
  return {
    snapshot, status, error: error ?? readError, isOpen, showWelcome, pending, saving, confirmLeave, action, navigate, open, refresh,
    openSettings: (openSettings: () => void) => leave(async () => { openSettings(); return true; }),
    retry: () => {
      const failed = failedWrite.current;
      if (failed?.type === 'defer') void action(failed);
      else if (failed?.type === 'navigate') void navigate(failed.step);
      else setRetryVersion(value => value + 1);
    },
    begin: async () => {
      const write = action({ type: 'navigate', step: 'overview' });
      const generation = navigationId.current;
      const saved = await write;
      if (generation !== navigationId.current) return;
      if (saved) {
        localStorage.setItem('natively_seen_startup_v1', 'true'); setShowWelcome(false); setIsOpen(true);
      } else {
        setShowWelcome(false); setIsOpen(false);
      }
    },
    defer: () => {
      navigationId.current++;
      setPending(false);
      return leave(async () => {
        setIsOpen(false); setShowWelcome(false);
        if (failedWrite.current?.type !== 'defer') {
          failedWrite.current = null;
          setError(null);
        }
        void action({ type: 'defer' });
        return true;
      });
    },
    registerFormGuard: (form: OnboardingFormGuard) => { guard.current = form; return () => { if (guard.current === form) guard.current = undefined; }; },
    resolveLeave: async (choice: 'save' | 'discard' | 'stay') => {
      if (resolvingLeave.current) return;
      const form = guard.current;
      if (choice === 'save' && form?.saveError && form.isDirty()) {
        setError(form.saveError);
        return;
      }
      resolvingLeave.current = true; setSaving(true);
      try {
        if (!await resolveOnboardingLeave(choice, form)) {
          if (choice === 'save') setError('未能确认保存结果。请重试，或放弃未保存的修改后离开。');
          if (choice === 'stay') {
            pendingLeave.current = null; setConfirmLeave(false);
            setError(current => current === form?.saveError ? null : current);
          }
          return;
        }
      } finally { resolvingLeave.current = false; setSaving(false); }
      const operation = pendingLeave.current; pendingLeave.current = null; setConfirmLeave(false);
      await operation?.();
    },
  };
}
