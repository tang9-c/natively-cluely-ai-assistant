import { useEffect, useState } from 'react';

import type { MeetingAudioStatus } from '../../../shared/meetingAudio';

export function MeetingAudioMonitor() {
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
  }, []);

  useEffect(() => { setError(false); }, [status?.epoch]);
  if (!status) return null;

  const switchOutput = async (target: 'default' | 'sck') => {
    const accepted = await window.electronAPI.switchMeetingAudioOutput(status.epoch, target).catch(() => false);
    setError(!accepted);
  };

  return (
    <div className="no-drag mx-4 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-secondary">
      {(['mic', 'system'] as const).map(channel => (
        <label key={channel} className="flex items-center gap-1.5">
          {channel === 'mic' ? '麦克风' : '系统音频'}
          <meter className="w-12" min={0} max={1} value={Math.sqrt(status[channel])} />
        </label>
      ))}
      {status.micSilent && <span role="status">暂未检测到麦克风声音，若正在说话，请检查静音开关和输入设备。</span>}
      {status.state === 'recovering' && <span role="status" className="text-status-warning">系统音频中断，正在重试</span>}
      {status.state === 'failed' && <span role="alert" className="text-status-error">系统音频已停止，可能漏录对方发言</span>}
      {status.mismatch && (
        <span className="text-status-warning">
          所选扬声器与系统默认输出不同。
          <button className="underline underline-offset-2" onClick={() => void switchOutput('default')}>本场改用系统默认输出</button>
        </span>
      )}
      {status.canUseSck && (
        <button className="text-status-info underline underline-offset-2" onClick={() => void switchOutput('sck')}>
          本场改用 SCK 采集全局系统音频
        </button>
      )}
      {error && <span role="alert" className="text-status-error">切换未生效，请检查当前输出设备。</span>}
    </div>
  );
}
