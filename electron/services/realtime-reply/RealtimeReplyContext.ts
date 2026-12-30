import type { ProviderDataScope } from '../../llm/ProviderRouter';
import { estimateQCloudInputTokens, QCLOUD_INPUT_TOKEN_BUDGETS } from '../../llm/QCloudRequestPolicy';
import { replyInstructions, type Source, type Turn } from './RealtimeReplyPolicy';

type ContextInput = {
  mode: string;
  modeContext?: string;
  current: Turn;
  recent: Turn[];
  history: Turn[];
  lexicalFirstId?: string;
  materials: Source[];
  allowed: (source: Source) => boolean;
};
export type Prepared = {
  prompt: string;
  sent: ReadonlyMap<string, Source>;
  scopes: ProviderDataScope[];
  modeContext?: string;
  firstHistoryTime?: number;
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
  const ordered = [...turns.values()].sort((a,b)=>a.time-b.time || (a.order ?? 0)-(b.order ?? 0));
  const sent = new Map<string,Source>();
  const history: Record<string, {speaker: string; text: string; revision: number}> = {};
  for (const turn of ordered) {
    if (!allowed({...turn,kind:'transcript'})) return null;
  }
  const q: Source = {id:current.id,revision:current.revision,text:current.text,kind:'transcript'};
  if (!allowed(q)) return null;

  const materials: Record<string,string> = {};
  const scopes: ProviderDataScope[] = ['transcript'];
  const instructions = replyInstructions(input.mode);
  const wireTurn = (t: Turn) => ({speaker:t.speaker,text:t.text,revision:t.revision});
  const serialize = (entries = history, includedMaterials: Record<string,string> = {}, modeContext?: string) => instructions + '\n' + JSON.stringify({
    modeContext,history:entries,materials:includedMaterials,q:q.text,current:{speaker:current.speaker,revision:current.revision},
  });
  let prompt: string;
  const retained = ordered;
  let lexicalFirst = input.lexicalFirstId === undefined ? undefined : turns.get(input.lexicalFirstId);
  let lexicalFirstFits = false;
  while (true) {
    for (const key of Object.keys(history)) delete history[key];
    retained.forEach((t,i) => { history['s'+(i+1)] = wireTurn(t); });
    prompt = serialize();
    if (estimateQCloudInputTokens(prompt) <= budget) break;
    if (!retained.length) return null;
    if (lexicalFirst && !lexicalFirstFits) {
      lexicalFirstFits = estimateQCloudInputTokens(serialize({s1:wireTurn(lexicalFirst)})) <= budget;
      if (!lexicalFirstFits) {
        retained.splice(retained.indexOf(lexicalFirst),1);
        lexicalFirst = undefined;
        continue;
      }
    }
    // Keep the lexical leader when it fits alongside the question.
    retained.splice(retained[0] === lexicalFirst && retained.length > 1 ? 1 : 0,1);
  }
  retained.forEach((t,i) => sent.set('s'+(i+1),{id:t.id,revision:t.revision,text:t.text,speaker:t.speaker,kind:'transcript'}));
  sent.set('q',q);
  const seen = new Map<string, Source>();
  for (const source of input.materials) {
    if (source.kind !== 'reference_files' || !allowed(source)) continue;
    const identity = JSON.stringify([source.id,source.revision,source.chunkIndex ?? source.text]);
    const prior = seen.get(identity);
    if (prior && prior.text !== source.text) return null;
    if (!prior) seen.set(identity,source);
  }
  const selected = [...seen.values()];
  selected.forEach((source,i) => { materials['m'+(i+1)] = source.text; });
  let includedMaterials: typeof materials | undefined;
  if (selected.length && estimateQCloudInputTokens(JSON.stringify(materials)) <= 2000) {
    const candidate = serialize(history, materials);
    if (estimateQCloudInputTokens(candidate) <= budget) {
      prompt = candidate;
      includedMaterials = materials;
      selected.forEach((source,i) => sent.set('m'+(i+1),source));
    }
  }
  let modeContext: string | undefined;
  if (input.modeContext && estimateQCloudInputTokens(JSON.stringify(input.modeContext)) <= 2000) {
    const candidate = serialize(history, includedMaterials, input.modeContext);
    if (estimateQCloudInputTokens(candidate) <= budget) {
      prompt = candidate;
      modeContext = input.modeContext;
    }
  }
  if (includedMaterials || modeContext) scopes.push('reference_files');
  return {prompt,sent,scopes,modeContext,firstHistoryTime:retained[0]?.time};
}
