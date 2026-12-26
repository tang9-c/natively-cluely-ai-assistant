// Frozen short-meeting control at 2c71647c (offline comparison only). No IPC, card emission or persistence.
import type { LLMHelper } from '../electron/LLMHelper';
import { applyQCloudInputBudget } from '../electron/llm/QCloudRequestPolicy.ts';
import { parseReply, replyInstructions, selectRequest, type RealtimeReplyResult, type Source, type Turn } from '../tests/fixtures/realtime-reply/policy-2c71647c.mts';
import { resolveEffectiveSpeaker, type SpeakerIdentitySegmentLike } from '../shared/speakerIdentity.ts';

type Request = SpeakerIdentitySegmentLike & {
  mode: string;
  text: string;
  // Authorized human turns, oldest first. Plain text carries no verified identity.
  history: readonly (string | Pick<Turn, 'text' | 'speaker'>)[];
  thirdParties: readonly string[]; // Confirmed addressees outside our team.
  signal: AbortSignal; // Abort on revision, mode change, revocation or meeting end.
};

export async function suggestReply(
  llm: Pick<LLMHelper, 'isLocalOnly' | 'getCurrentModelExecutionKind' | 'generateContentStructured'>,
  input: Request,
): Promise<RealtimeReplyResult | null> {
  const text = input.text.trim();
  const speaker = resolveEffectiveSpeaker(input);
  if (!text || speaker === 'user' || speaker === 'assistant' || input.signal.aborted ||
      llm.isLocalOnly() || llm.getCurrentModelExecutionKind() !== 'cloud') return null;

  const current = { id: 'q', time: 0, revision: 0, text, speaker: speaker === 'interviewer' ? 'other' : 'unknown' } as const;
  const q = selectRequest(current, input.thirdParties);
  if (!q) return null;
  const sent = new Map<string, Source>();
  const history: Record<string, Pick<Turn, 'text' | 'speaker'>> = {};
  for (const [i, turn] of input.history.slice(-6).entries()) {
    const id = `s${i + 1}`;
    const entry = typeof turn === 'string' ? { text: turn, speaker: 'unknown' as const } :
      { text: turn.text, speaker: turn.speaker };
    history[id] = entry;
    sent.set(id, { id, revision: 0, kind: 'transcript', ...entry });
  }
  sent.set('q', { id: current.id, revision: current.revision, kind: 'transcript', text: q, speaker: current.speaker });
  const prompt = replyInstructions(input.mode) + '\n' + JSON.stringify({ mode: input.mode, history, q });
  if (applyQCloudInputBudget(prompt, 'realtime_answer').truncated) return null;
  try {
    // LLMHelper checks provider data scopes before sending the selected-model request.
    const raw = await llm.generateContentStructured(prompt, {
      providerStrategy: 'selected_model_only', dataScopes: ['transcript'], abortSignal: input.signal,
      qcloudRequestClass: 'realtime_answer', maxOutputTokens: 256, totalTimeoutMs: 3000,
    });
    if (input.signal.aborted) return null;
    return parseReply(raw, sent);
  } catch {
    return null;
  }
}
