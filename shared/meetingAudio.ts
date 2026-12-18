export interface MeetingAudioStatus {
  epoch: number;
  state: 'starting' | 'healthy' | 'recovering' | 'failed';
  mismatch: boolean;
  canUseSck: boolean;
  mic: number;
  micSilent: boolean;
  system: number;
}
