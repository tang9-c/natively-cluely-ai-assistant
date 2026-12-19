import type { LocalSttWorkerLease } from '../LocalSttWorkerPool';
import { parseSenseVoiceOutput, shouldDropSenseVoiceHallucination } from './textCleaner';

/** Decode a snapshot, never consume the audio or queue a backlog of previews. */
export class SenseVoicePreview {
  private generation = 0;
  private busy = false;
  private nextMs = 1000;
  private previous = '';

  constructor(private readonly worker: LocalSttWorkerLease) {}

  update(durationMs: number, snapshot: () => Float32Array | undefined,
    language: string, emit: (text: string) => void): void {
    if (!this.worker.isReady || this.busy || durationMs < this.nextMs) return;
    this.nextMs = durationMs + 1000;
    const samples = snapshot();
    if (!samples?.length) return;

    const generation = this.generation;
    this.busy = true;
    void this.worker.transcribe(samples, { taskId: 'sensevoice-preview' }).then(result => {
      if (generation !== this.generation) return;
      const parsed = parseSenseVoiceOutput(result.text);
      if (!parsed.text || parsed.text === this.previous ||
          shouldDropSenseVoiceHallucination(parsed, { recognitionLanguageKey: language })) return;
      this.previous = parsed.text;
      emit(parsed.text);
    }, () => {
      // Preview inference is optional. Keep the original audio for the final pass.
    }).finally(() => { this.busy = false; });
  }

  reset(): void {
    this.generation++;
    this.nextMs = 1000;
    this.previous = '';
  }
}
