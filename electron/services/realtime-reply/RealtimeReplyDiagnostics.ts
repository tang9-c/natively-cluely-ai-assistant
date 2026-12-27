import { randomUUID } from 'node:crypto';
import type { R2ProviderTiming, StructuredGenerationTimingEvent } from '../../LLMHelper';
import type { ReplyRejection } from './RealtimeReplyPolicy';

type Outcome = 'cancelled' | 'expired' | 'unavailable' | 'context_rejected' | 'access_changed' |
  'preparation_error' | 'generation_error' | 'silent' | 'protocol_rejected' | 'speaking' |
  'verification_unavailable' | 'verification_rejected' |
  'show_error' | 'show_without_read' | 'read_without_ack' | 'ack_rejected' | 'acknowledged' | HiddenOutcome;
export type ReplyWindowStage = 'show' | 'read' | 'ack';
type HiddenOutcome = `${ReplyWindowStage}_hidden`;
type LocalStage = 'generationStartMs' | 'returnedMs' | 'validatedMs' | 'verifiedMs' | 'showMs' | 'readMs' | 'ackAttemptMs' | 'ackMs';

// All stage timestamps are offsets from the final, not additive durations.
export type ReplyDiagnostic = Partial<Record<LocalStage, number>> &
  Pick<R2ProviderTiming, 'status' | 'upstreamMs' | 'finishReason' | 'backend'> & {
    requestId: string; outcome: Outcome; rejection?: ReplyRejection; endedMs: number;
    queueMs?: number; dequeuedMs?: number; sentMs?: number; headersMs?: number;
    firstChunkMs?: number; bodyEndMs?: number; parsedMs?: number;
  };
export type ReplyDiagnosticSink = (row: ReplyDiagnostic) => void;

// Only instantiated by observers. No additional timers, raw output or per-token events.
export class ReplyTrace {
  readonly requestId = randomUUID();
  private readonly stages: Partial<Record<LocalStage, number>> = {};
  private provider?: Readonly<R2ProviderTiming>;
  private hidden?: HiddenOutcome;

  constructor(private readonly final: number, private readonly now: () => number,
              private sink: ReplyDiagnosticSink | undefined) {}

  readonly timingSink = (event: StructuredGenerationTimingEvent) => {
    if (event.requestId === this.requestId && event.r2) this.provider = event.r2;
  };

  mark(stage: LocalStage): void {
    this.stages[stage] ??= this.now() - this.final;
    if (stage === 'readMs' || stage === 'ackAttemptMs') this.hidden = undefined;
  }

  noteHidden(stage: ReplyWindowStage): void {
    if (stage !== 'show') this.mark(stage === 'read' ? 'readMs' : 'ackAttemptMs');
    this.hidden = `${stage}_hidden`;
  }

  expire(): void {
    const {showMs, readMs} = this.stages;
    if (this.hidden) return this.finish(this.hidden);
    if (showMs === undefined) return this.finish('expired');
    this.finish(readMs === undefined ? 'show_without_read' : 'read_without_ack');
  }

  finish(outcome: Outcome, rejection?: ReplyRejection): void {
    const sink = this.sink;
    if (!sink) return;
    this.sink = undefined;
    const provider = this.provider;
    const offset = (at?: number) => at === undefined ? undefined : at + (performance.timeOrigin - this.final);
    try {
      sink({
        requestId:this.requestId, outcome, rejection, endedMs:this.now()-this.final, ...this.stages,
        queueMs:offset(provider?.queueAt), dequeuedMs:offset(provider?.dequeuedAt),
        sentMs:offset(provider?.fetchAt), headersMs:offset(provider?.headersAt),
        firstChunkMs:offset(provider?.firstChunkAt), bodyEndMs:offset(provider?.bodyEndAt),
        parsedMs:offset(provider?.parsedAt), status:provider?.status, upstreamMs:provider?.upstreamMs,
        finishReason:provider?.finishReason, backend:provider?.backend,
      });
    } catch { /* An observer must never interrupt a meeting. */ }
  }
}
