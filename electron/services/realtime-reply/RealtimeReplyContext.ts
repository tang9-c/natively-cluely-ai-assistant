import type { ProviderDataScope } from '../../llm/ProviderRouter';
import { estimateQCloudInputTokens, QCLOUD_INPUT_TOKEN_BUDGETS } from '../../llm/QCloudRequestPolicy';
import { correction, indexMaterial, indexedMaterialConflict, materialConflict, overlaps, replyInstructions, type Source, type Turn } from './RealtimeReplyPolicy';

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

// Only needed when history exceeds the wire budget. Protect both sides of corrections.
function protectedTurns(ordered: Turn[], recent: Turn[]): Set<string> {
  const keep = new Set(recent.slice(-2).map(t => t.id));
  const statements = ordered.map(t=>indexMaterial(t.text));
  for (const [i,current] of statements.entries()) {
    if (current.parts.some(p=>p.field || p.correction)) keep.add(ordered[i].id);
    if (i && current.parts[0]?.correction) keep.add(ordered[i-1].id);
    for (let j=0; j<i; j++) {
      if (!indexedMaterialConflict(current,statements[j])) continue;
      keep.add(ordered[i].id);
      keep.add(ordered[j].id);
    }
  }
  return keep;
}

export function prepareContext(input: ContextInput, budget = QCLOUD_INPUT_TOKEN_BUDGETS.realtime_reply): Prepared | null {
  const {current, allowed} = input;
  const turns = new Map<string,Turn>();
  for (const turn of [...input.history,...input.recent.slice(-6)]) {
    if (turn.id !== current.id && (turns.get(turn.id)?.revision ?? -1) < turn.revision) turns.set(turn.id,turn);
  }
  const ordered = [...turns.values()].sort((a,b)=>a.time-b.time);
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
  const serialize = () => instructions + '\n' + JSON.stringify({history,materials,q:q.text,current:{speaker:current.speaker,revision:current.revision}});
  let keep: Set<string> | undefined;
  let prompt: string;
  let retained = ordered;
  while (true) {
    for (const key of Object.keys(history)) delete history[key];
    retained.forEach((t,i) => { history['s'+(i+1)] = {speaker:t.speaker,text:t.text,revision:t.revision}; });
    prompt = serialize();
    if (estimateQCloudInputTokens(prompt) <= budget) break;
    keep ??= protectedTurns(ordered,input.recent);
    const discard = retained.find(t => !keep.has(t.id) && !overlaps(q.text,t.text));
    if (!discard) return null;
    retained = retained.filter(t => t !== discard);
  }
  retained.forEach((t,i) => sent.set('s'+(i+1),{id:t.id,revision:t.revision,text:t.text,speaker:t.speaker,kind:'transcript'}));
  sent.set('q',q);
  const seen = new Map<string, Source>();
  for (const source of input.materials) {
    if (source.kind !== 'reference_files' || !allowed(source)) continue;
    const identity = JSON.stringify([source.id,source.revision,source.chunkIndex ?? source.text]);
    const prior = seen.get(identity);
    if (prior && prior.text !== source.text) return null;
    if (prior) continue;
    seen.set(identity,source);
    const key = 'm' + seen.size;
    materials[key] = source.text;
    const candidate = estimateQCloudInputTokens(JSON.stringify(materials)) <= 2000 ? serialize() : undefined;
    if (!candidate || estimateQCloudInputTokens(candidate) > budget) {
      // Dropping a correction or a conflicting chunk can turn a stale claim into a confirmed answer.
      if (correction.test(source.text) || input.materials.some(other =>
          other !== source && other.kind === 'reference_files' && allowed(other) &&
          ((other.id === source.id && other.revision === source.revision) ||
            materialConflict(source.text,other.text) || materialConflict(other.text,source.text)))) return null;
      delete materials[key];
      continue;
    }
    prompt = candidate;
    sent.set(key,source);
  }
  if (Object.keys(materials).length) scopes.push('reference_files');
  return {prompt,sent,scopes};
}
