export interface MeetingAudioStatus {
  epoch: number;
  state: 'starting' | 'healthy' | 'recovering' | 'failed';
  systemInterrupted: boolean;
  signal: 'pending' | 'quiet' | 'checking' | 'unverified' | 'active';
  micFailed: boolean;
  mismatch: boolean;
  canUseSck: boolean;
  mic: number;
  micSilent: boolean;
  system: number;
}

export interface MeetingStateEvent {
  isActive: boolean;
  epoch?: number;
  audioGaps?: { channel: 'system' | 'mic'; start: number; end: number }[];
}
