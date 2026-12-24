// Isolated Chinese short-meeting evaluator. No IPC, card emission or persistence.
import type { LLMHelper } from '../electron/LLMHelper';
import { applyQCloudInputBudget } from '../electron/llm/QCloudRequestPolicy.ts';
import { resolveEffectiveSpeaker, type SpeakerIdentitySegmentLike } from '../shared/speakerIdentity.ts';

type Request = SpeakerIdentitySegmentLike & {
  mode: string;
  text: string;
  history: readonly string[]; // Authorized human turns only, oldest first.
  thirdParties: readonly string[]; // Confirmed addressees outside our team.
  signal: AbortSignal; // Abort on revision, mode change, revocation or meeting end.
};

import { parseReply, replyInstructions, selectRequest, type RealtimeReplyResult, type Source } from '../electron/services/realtime-reply/RealtimeReplyPolicy.ts';

export async function suggestReply(
  llm: Pick<LLMHelper, 'isLocalOnly' | 'getCurrentModelExecutionKind' | 'generateContentStructured'>,
  input: Request,
): Promise<RealtimeReplyResult | null> {
  const text = input.text.trim();
  const speaker = resolveEffectiveSpeaker(input);
  if (!text || speaker === 'user' || speaker === 'assistant' || input.signal.aborted ||
      llm.isLocalOnly() || llm.getCurrentModelExecutionKind() !== 'cloud') return null;

  const q = selectRequest({ id: 'q', time: 0, revision: 0, text, speaker: 'unknown' }, input.thirdParties);
  if (!q) return null;
  const history = Object.fromEntries(input.history.slice(-6).map((turn, i) => [`s${i + 1}`, turn]));
  const prompt = replyInstructions(input.mode) + '\n' + JSON.stringify({ mode: input.mode, history, q });
  if (applyQCloudInputBudget(prompt, 'realtime_answer').truncated) return null;
  try {
    // LLMHelper checks provider data scopes before sending the selected-model request.
    const raw = await llm.generateContentStructured(prompt, {
      providerStrategy: 'selected_model_only', dataScopes: ['transcript'], abortSignal: input.signal,
      qcloudRequestClass: 'realtime_answer', maxOutputTokens: 256, totalTimeoutMs: 3000,
    });
    if (input.signal.aborted) return null;
    const sent = new Map<string, Source>();
    for (const [id, text] of Object.entries(history)) sent.set(id, {id, text, revision: 0, kind: 'transcript'});
    return parseReply(raw, sent);
  } catch {
    return null;
  }
}
