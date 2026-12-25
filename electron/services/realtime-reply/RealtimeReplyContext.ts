import type { ProviderDataScope } from '../../llm/ProviderRouter';
import { estimateQCloudInputTokens, QCLOUD_INPUT_TOKEN_BUDGETS } from '../../llm/QCloudRequestPolicy';
import { replyInstructions, type Source, type Turn } from './RealtimeReplyPolicy';

type ContextInput = {
  mode: string;
  current: Turn;
  recent: Turn[];
  history: Turn[];
  materials: Source[];
  allowed: (source: Source) => boolean;
};
export type Prepared = {
  prompt: string;
  sent: ReadonlyMap<string, Source>;
  scopes: ProviderDataScope[];
};

export function stillAllowed(p: Prepared, allowed: ContextInput['allowed']): boolean {
  return [...p.sent.values()].every(allowed);
}

export function prepareContext(input: ContextInput, budget = QCLOUD_INPUT_TOKEN_BUDGETS.realtime_reply): Prepared | null {
  const {current, allowed} = input;
  const turns = new Map<string,Turn>();
  for (const turn of [...input.history,...input.recent.slice(-6)]) {
    if (turn.id !== current.id && (turns.get(turn.id)?.revision ?? -1) < turn.revision) turns.set(turn.id,turn);
  }
  const sent = new Map<string,Source>();
  const history: Record<string, {speaker: string; text: string}> = {};
  for (const t of [...turns.values()].sort((a,b)=>a.time-b.time)) {
    const source: Source = { id:t.id, revision:t.revision, text:t.text, speaker:t.speaker, kind:'transcript' };
    // Removing one member of a correction pair could change the answer.
    if (!allowed(source)) return null;
    const key = 's' + (sent.size+1);
    sent.set(key,source);
    history[key] = {speaker:t.speaker,text:t.text};
  }
  const q: Source = {id:current.id,revision:current.revision,text:current.text,kind:'transcript'};
  if (!allowed(q)) return null;
  sent.set('q',q);
  const materials: Record<string,string> = {};
  const scopes: ProviderDataScope[] = ['transcript'];
  const instructions = replyInstructions(input.mode);
  const serialize = () => instructions + '\n' + JSON.stringify({history,materials,q:q.text});
  if (estimateQCloudInputTokens(serialize()) > budget) return null;
  const seen = new Set<string>();
  for (const source of input.materials) {
    if (source.kind !== 'reference_files' || !allowed(source) || seen.has(source.id)) continue;
    seen.add(source.id);
    const key = 'm' + seen.size;
    materials[key] = source.text;
    if (estimateQCloudInputTokens(JSON.stringify(materials)) > 2000 || estimateQCloudInputTokens(serialize()) > budget) {
      delete materials[key];
      continue;
    }
    sent.set(key,source);
  }
  if (Object.keys(materials).length) scopes.push('reference_files');
  return {prompt:serialize(),sent,scopes};
}
