import { useEffect, useState } from 'react';

import type { MeetingAudioStatus } from '../../../shared/meetingAudio';

export function MeetingAudioMonitor({ failure, suppressSystemNotice }: {
  failure: { message: string; code?: string } | null;
  suppressSystemNotice: boolean;
}) {
  const [status, setStatus] = useState<MeetingAudioStatus | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!window.electronAPI?.getMeetingAudioStatus) return;
    let stopped = false;
    let timer: number;
    const refresh = async () => {
      const next = await window.electronAPI.getMeetingAudioStatus().catch(() => null);
      if (stopped) return;
      setStatus(next);
      timer = window.setTimeout(refresh, 400);
    };
    void refresh();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [failure]);

  useEffect(() => { setError(false); }, [status?.epoch, status?.state, status?.mismatch]);
  if (!status && !failure) return null;

  const failed = !suppressSystemNotice && (!!failure || status?.state === 'failed');
  const bothFailed = failed && status?.micFailed;
  const unverified = !suppressSystemNotice && !failed && status?.signal === 'unverified';
  const quiet = !suppressSystemNotice && !failed && status?.signal === 'quiet';
  const interrupted = failure ? failure.code !== 'SYSTEM_AUDIO_UNAVAILABLE' : status?.systemInterrupted;
  const mismatch = status?.mismatch && status.state !== 'recovering';
  const target = bothFailed ? null : mismatch ? 'default' : status?.canUseSck ? 'sck' : null;

  const switchOutput = async (target: 'default' | 'sck') => {
    if (!status) return;
    const accepted = await window.electronAPI.switchMeetingAudioOutput(status.epoch, target).catch(() => false);
    setError(!accepted);
  };

  return (
    <div role="group" aria-label="会议音频" className="no-drag mx-4 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
      {status && (['mic', 'system'] as const).map(channel => (
        <label key={channel} className="flex items-center gap-1.5">
          {channel === 'mic' ? '麦克风' : '系统音频'}
          <meter className="w-12" min={0} max={1} value={Math.sqrt(status[channel])} />
        </label>
      ))}
      {!suppressSystemNotice && !failed && mismatch && <span>所选扬声器与系统默认输出不同</span>}
      {!suppressSystemNotice && !failed && !mismatch && status?.signal === 'checking' && <span>等待系统声音确认恢复</span>}
      {unverified && !mismatch && <span role="status">仍未检测到系统声音，请确认会议软件的扬声器</span>}
      {quiet && !mismatch && (
        <span title="如果对方正在说话，请检查会议软件的扬声器是否与采集设备一致">暂无系统声音</span>
      )}
      {failed && (
        <span role={bothFailed || interrupted ? 'alert' : 'status'} className={bothFailed || interrupted ? 'text-status-error' : 'text-status-warning'}>
          {bothFailed ? '麦克风和系统音频均不可用' : failure?.message || (interrupted ? '系统音频已中断，可能漏录对方发言' : '系统音频不可用，线上发言可能漏录')}
        </span>
      )}
      {!suppressSystemNotice && (failed || mismatch || unverified || (quiet && target)) && (
        error || !target ? (
          <button className="underline underline-offset-2" onClick={() => void window.electronAPI.openSettingsTab('audio')}>
            {error ? '切换未生效，检查音频设置' : '检查音频设置'}
          </button>
        ) : (
          <button className="text-status-info underline underline-offset-2" onClick={() => void switchOutput(target)}>
            {target === 'default' ? '本场改用系统默认输出' : '本场改用全局系统音频'}
          </button>
        )
      )}
    </div>
  );
}
