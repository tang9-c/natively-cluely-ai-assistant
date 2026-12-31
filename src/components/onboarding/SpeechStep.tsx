import { useEffect, useRef, useState } from 'react';
import type { OnboardingSnapshot, OnboardingStateResult } from '../../../shared/onboarding';
import type { OnboardingFormGuard } from '../../hooks/useOnboarding';
import { onboardingErrorText, saveAndValidateOnboarding, validateSavedOnboarding } from '../../utils/onboardingActions';
import { supportsInMeetingValidation } from '../../../shared/onboarding';
import { getSpeechProviderLabel, getRecognitionLanguageLabel, getSpeechSettingsTab } from '../../utils/settingsDisplay';
const control = 'mt-2 w-full rounded-lg border border-border-muted bg-bg-elevated px-3 py-2 text-sm';
const button = 'rounded-lg border border-border-muted px-3 py-2 text-xs hover:bg-bg-item-active disabled:opacity-40';
export default function SpeechStep({ snapshot, refresh, registerFormGuard, onOpenSettings, onDownload }: {
  snapshot: OnboardingSnapshot; refresh(): Promise<OnboardingStateResult>;
  registerFormGuard(form: OnboardingFormGuard): () => void; onOpenSettings(tab: string): void;
  onDownload(modelId: string, revision: number, provider: string): Promise<boolean>;
}) {
  const api = window.electronAPI, check = snapshot.checks.stt;
  const keySetters: Record<string, (value: string) => Promise<{ success: boolean }>> = {
    'doubao-auc': api.setDoubaoApiKey, doubao: api.setDoubaoApiKey,
    'qcloud-stt': value => api.setNativelyApiKey(value, { selectAsDefault: false, deferValidation: true }), groq: api.setGroqSttApiKey,
    openai: api.setOpenAiSttApiKey, deepgram: api.setDeepgramApiKey, elevenlabs: api.setElevenLabsApiKey,
    azure: api.setAzureApiKey, ibmwatson: api.setIbmWatsonApiKey, soniox: api.setSonioxApiKey,
  };
  const initialProvider = check.provider && check.provider !== 'none' ? check.provider : 'local-sensevoice';
  const [originalProvider] = useState(initialProvider);
  const [provider, setProvider] = useState(initialProvider), [language, setLanguage] = useState('');
  const [languages, setLanguages] = useState<Record<string, { label?: string; name?: string; group?: string }>>({});
  const [saved, setSaved] = useState({ provider: initialProvider, language: '' });
  const [key, setKey] = useState(''), [changingKey, setChangingKey] = useState(false);
  const [catalog, setCatalog] = useState<{ id: string; name: string; sizeMb: number; status: string }[]>([]);
  const [whisperId, setWhisperId] = useState(check.modelId || ''), [savedWhisperId, setSavedWhisperId] = useState(check.modelId || '');
  const model = provider === 'local-whisper'
    ? catalog.find(item => item.id === whisperId)
    : catalog.find(item => item.id === check.modelId) ?? catalog[0];
  const [perChannel, setPerChannel] = useState(false);
  const [pending, setPending] = useState(false), [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  const [missingKey, setMissingKey] = useState(false);
  const local = provider.startsWith('local-');
  const hasSavedKey = provider === 'qcloud-stt' ? check.qcloudKeyConfigured === true : check.configured && provider === check.provider;
  const currentModel = provider === check.provider && (provider !== 'local-whisper' || whisperId === check.modelId);
  const currentCheck = currentModel && language === (check.languageKey ?? saved.language);
  const downloading = currentModel && snapshot.downloads.find(d => d.modelId === check.modelId && d.status === 'running');
  const downloadError = currentModel && snapshot.downloads.find(d => d.modelId === check.modelId && d.status === 'failed');
  const checkError = currentCheck ? check.errorCode : undefined;
  const busy = pending || snapshot.meeting.isActive || snapshot.meeting.isStarting || check.status === 'checking';
  const dirty = key.length > 0 || provider !== saved.provider || language !== saved.language || (provider === 'local-whisper' && whisperId !== savedWhisperId);
  const canValidateSaved = currentCheck && !dirty && !changingKey && hasSavedKey && !!check.configIdentity && supportsInMeetingValidation('stt', check.provider);
  const validationBusy = pending || snapshot.meeting.isStarting || check.status === 'checking' || (snapshot.meeting.isActive && !canValidateSaved);
  useEffect(() => {
    let active = true;
    Promise.all([api.getRecognitionLanguages(), api.getSttLanguage()]).then(([list, current]) => {
      if (active) { setLanguages(list); setLanguage(current); setSaved(s => ({ ...s, language: current })); }
    }).catch(() => { if (active) setError('无法读取语音配置，请重试。'); });
    return () => { active = false; };
  }, [api]);
  useEffect(() => {
    let active = true;
    if (provider !== 'local-whisper' && provider !== 'local-sensevoice') return;
    const whisper = provider === 'local-whisper';
    const read = async (readConfig: boolean) => {
      try {
        const [result, config] = await Promise.all([
          whisper ? api.localWhisperGetModels() : api.localSenseVoiceGetModels(),
          whisper && readConfig ? api.localWhisperGetChannelConfig() : undefined,
        ]);
        if (!active) return;
        setCatalog(result.models);
        if (config) {
          const id = config.globalModelId || check.modelId || '';
          setWhisperId(id); setSavedWhisperId(id); setPerChannel(config.enabled);
        }
      } catch {
        if (active) setError('无法读取模型目录，请重试。');
      }
    };
    const onComplete = whisper ? api.onLocalWhisperDownloadComplete : api.onLocalSenseVoiceDownloadComplete;
    void read(true);
    const off = onComplete(() => { void read(false); });
    return () => { active = false; off(); };
  }, [provider, check.modelId, api]);
  const save = async (signal?: AbortSignal): Promise<boolean> => {
    if (busy || (key && !keySetters[provider])) return false;
    try {
      if (key) {
        const result = await keySetters[provider](key);
        signal?.throwIfAborted();
        if (!result.success) { setError(onboardingErrorText('storage_failed')); return false; }
        setKey(''); setChangingKey(false);
      }
      if (provider === 'local-whisper' && whisperId !== savedWhisperId) {
        if (!(await api.localWhisperSetModel(whisperId)).success) { setError('未能保存当前模型。'); return false; }
        signal?.throwIfAborted();
        setSavedWhisperId(whisperId);
      }
      if (language !== saved.language && !(await api.setRecognitionLanguage(language)).success) { setError('未能保存会议语言。'); return false; }
      signal?.throwIfAborted();
      if (provider !== check.provider && !(await api.setSttProvider(provider as Parameters<typeof api.setSttProvider>[0])).success) { setError('未能保存语音服务。'); return false; }
      signal?.throwIfAborted();
      setSaved({ provider, language }); setStatus('已保存，尚未验证语音服务'); return true;
    } catch { if (!signal?.aborted) setError(onboardingErrorText('storage_failed')); return false; }
  };
  useEffect(() => registerFormGuard({ isDirty: () => dirty, save, discard: () => { setKey(''); setProvider(saved.provider); setLanguage(saved.language); setWhisperId(savedWhisperId); } }), [dirty, saved, key, language, provider, whisperId, savedWhisperId, busy, registerFormGuard]);
  const validate = async () => {
    if (validationBusy) return;
    if (!local && keySetters[provider] && (!hasSavedKey || changingKey) && !key.trim()) {
      setMissingKey(true); setError(provider === 'qcloud-stt' ? '请填写 QCLOUD API Key。' : '请填写语音识别密钥。'); keyInput.current?.focus(); return;
    }
    setMissingKey(false); setPending(true); setError(null);
    const validateSaved = { target: 'stt' as const, refresh,
      validate: (revision: number) => api.validateOnboardingService({ target: 'stt', expectedRevision: revision }) };
    const result = snapshot.meeting.isActive
      ? { ...await validateSavedOnboarding(validateSaved), saved: true }
      : await saveAndValidateOnboarding({ ...validateSaved, save, clear: () => setKey('') });
    setPending(false); setStatus(result.saved ? result.success ? '本次检查通过' : '已保存，检查未通过' : null);
    if (!result.success) setError(onboardingErrorText(result.errorCode));
    await refresh();
  };
  const download = async (replace = false) => {
    if (!model || busy) return;
    if (replace && !window.confirm('重新下载将替换此模型的文件，不影响其他模型。继续？')) return;
    setPending(true); setError(null);
    try {
      if (!await save()) return;
      const current = await refresh(); if (!current.success) { setError(onboardingErrorText(current.errorCode)); return; }
      if (!await onDownload(model.id, current.snapshot.progress.configRevision.stt, provider)) setError('下载未能开始，模型可能正在使用中，请重试。');
    } finally { setPending(false); }
  };
  return <section className="space-y-5">
    <div><h1 tabIndex={-1} className="text-2xl font-medium">设置语音识别</h1><p className="mt-2 text-sm text-text-secondary">沿用当前服务；未配置时推荐本地 SenseVoice。</p></div>
    <fieldset disabled={busy} className="space-y-4">
      <label className="block text-sm">会议语言<select aria-label="会议语言" className={control} value={language} onChange={e => { setLanguage(e.target.value); setStatus(null); setError(null); setMissingKey(false); }}>
        {language && !languages[language] && <option value={language}>{language}</option>}{Object.entries(languages).map(([value, lang]) => <option key={value} value={value}>{getRecognitionLanguageLabel(lang, value)}</option>)}
      </select></label>
      <label className="block text-sm">语音提供商<select aria-label="语音提供商" className={control} value={provider} onChange={e => { setKey(''); setProvider(e.target.value); setChangingKey(false); setMissingKey(false); setStatus(null); setError(null); }}>
        <option value="local-sensevoice">{getSpeechProviderLabel('local-sensevoice')}</option><option value="doubao-auc">{getSpeechProviderLabel('doubao-auc')}</option>
        <option value="qcloud-stt">{getSpeechProviderLabel('qcloud-stt')}</option>{!['local-sensevoice', 'doubao-auc', 'qcloud-stt', 'none'].includes(originalProvider) && <option value={originalProvider}>当前提供商 · {getSpeechProviderLabel(originalProvider)}</option>}
      </select></label>
      {local ? <div className="space-y-3 rounded-xl border border-border-muted p-4">
        {provider === 'local-whisper' && <label className="block text-sm">当前 Whisper 模型<select aria-label="当前 Whisper 模型" disabled={perChannel} className={control} value={model?.id ?? ''} onChange={event => { setWhisperId(event.target.value); setStatus(null); setError(null); }}>
          <option value="" disabled>请选择 Whisper 模型</option>
          {catalog.map(m => <option key={m.id} value={m.id}>{m.name} · {m.sizeMb} MB</option>)}
        </select>{perChannel && <span className="mt-2 block text-xs text-text-secondary">沿用现有每通道模型；高级修改可返回原设置。</span>}</label>}
        <h2 className="text-sm font-medium">{model?.name ?? provider}{model?.sizeMb ? ` · 约 ${model.sizeMb} MB` : ''}</h2>
        <p className="text-xs text-text-secondary">本地识别，音频无需为转写上传云端。文件准备后检查运行时能否加载，不录音。</p>
        {downloading ? <div role="status"><progress aria-label="模型下载进度" value={downloading.progress ?? 0} max={100} className="w-full" /><p className="text-xs">正在下载 {downloading.progress ?? 0}% · 可先配置 AI</p></div>
          : model?.status === 'missing' ? <button className={button} onClick={() => void download()}>下载模型</button>
          : <button className={button} disabled={provider === 'local-whisper' && !model && !perChannel} onClick={() => void validate()}>检查模型</button>}
        <p className="text-xs text-text-secondary">下载模型包含完成后的加载检查；切页后下载继续。</p>
        {(error || downloadError) && !downloading && local && <button className={button} onClick={() => void download(true)}>重新下载</button>}
      </div> : <div className="space-y-3 rounded-xl border border-border-muted p-4">
        <p className="text-xs leading-relaxed text-text-secondary">语音将发送至所选识别服务。验证可能发送内置样本，不采集你的声音；凭据可访问不等于会议转写成功。AI 转写文本范围在下一步独立设置。</p>
        {!keySetters[provider] ? <p className="text-xs text-text-secondary">沿用已保存凭据；修改此服务的认证请返回原设置。</p> : hasSavedKey && !changingKey ? <div className="text-xs">{provider === 'qcloud-stt' ? 'QCLOUD API 密钥已保存，语音识别与 AI 共用。' : 'STT 密钥已保存'} <button className={button} onClick={() => setChangingKey(true)}>更换语音密钥</button></div>
          : <label className="block text-sm">{provider === 'qcloud-stt' ? 'QCLOUD API Key' : '语音 API Key'}<input ref={keyInput} aria-invalid={missingKey} aria-describedby={missingKey ? 'onboarding-speech-error' : undefined} type="password" autoComplete="off" className={control} value={key} onChange={e => setKey(e.target.value)} /></label>}
        {provider === 'qcloud-stt' && !hasSavedKey && <p className="text-xs text-text-secondary">可使用与 AI 相同的 QCLOUD API Key，无需另行申请语音密钥。</p>}
        {!snapshot.meeting.isActive && <button className={button} onClick={() => void validate()}>保存并验证语音服务</button>}
        <button className={button} onClick={() => onOpenSettings(getSpeechSettingsTab(provider))}>配置帮助</button>
      </div>}
      {local && provider === 'local-whisper' && <button className={button} onClick={() => onOpenSettings(getSpeechSettingsTab(provider))}>修改当前 Whisper 模型</button>}
    </fieldset>
    {snapshot.meeting.isActive && <div className="space-y-2">
      <button disabled={validationBusy} className={button} onClick={() => void validate()}>验证已保存的语音服务</button>
      {!canValidateSaved && <p className="text-xs text-status-info">会中只能验证已保存且未改动的云端配置。修改配置或检查本地模型，请结束会议后继续。</p>}
    </div>}
    <p className={`text-xs ${pending || currentCheck && check.status === 'previously_verified' ? 'text-status-info' : currentCheck && check.status === 'verified' ? 'text-status-success' : 'text-text-secondary'}`}>{pending ? snapshot.meeting.isActive ? '正在验证已保存的语音服务…' : '正在保存并检查…' : !currentCheck ? '配置已更改，保存后重新检查。' : check.status === 'verified' ? '本次检查通过' : check.status === 'previously_verified' ? '上次检查通过，沿用历史回执' : status ?? (check.configured ? '已保存，尚未验证语音服务' : '尚未配置')}{currentCheck && check.depth ? ` · ${check.depth === 'model_load' ? '模型加载' : '凭据访问'}` : ''}</p>
    {(error || downloadError || checkError) && <p id="onboarding-speech-error" role="alert" className={`text-xs ${!error && !downloadError && checkError === 'unsupported_check' ? 'text-status-warning' : 'text-status-error'}`}>{error ?? (downloadError ? onboardingErrorText(downloadError.errorCode) : check.messageKey === 'onboarding.language_unsupported' ? '当前语音服务不支持所选语言，请更改语言或服务。' : onboardingErrorText(checkError))}</p>}
    {(error || downloadError || currentCheck && check.status === 'failed') && <button disabled={downloadError ? busy : validationBusy} className={button} onClick={() => void (downloadError ? download() : validate())}>重试</button>}
    {checkError === 'unsupported_check' && <button className={button} onClick={() => onOpenSettings(getSpeechSettingsTab(provider))}>返回原语音设置</button>}
  </section>;
}
