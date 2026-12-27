import { createHash, randomUUID } from 'node:crypto';
import type { LLMHelper } from '../../LLMHelper';
import type { IEmbeddingProvider } from '../../rag/providers/IEmbeddingProvider';
import { afterWithdrawal, endsRequest, isFiller, materialConflict, indexMaterial, indexedMaterialConflict, decodeReply, selectRequest, type Turn, type Source, type RealtimeReplyResult } from './RealtimeReplyPolicy';
import { ReplyTrace, type ReplyDiagnosticSink, type ReplyWindowStage } from './RealtimeReplyDiagnostics';
import { prepareContext, stillAllowed, type Prepared } from './RealtimeReplyContext';
import { RealtimeReplyRetriever } from './RealtimeReplyRetriever';

import type { ReplyCard, ReplyEvent, ReplyKey } from '../../../shared/realtimeReply';

export type ShownReply = ReplyCard & {
  question: Turn; shownAt: number; sources: Pick<Source, 'id' | 'revision' | 'kind' | 'chunkIndex'>[];
};

type ReplyDeps = {
  sessionGeneration: string;
  modeId: string;
  valid?: (sources: Iterable<Source>) => boolean;
  watch?: (invalidate: () => void) => () => void;
  llm: Pick<LLMHelper, 'isLocalOnly' | 'getCurrentModelExecutionKind' | 'generateContentStructured'> &
    Partial<Pick<LLMHelper, 'onModelChanged'>>;
  allowed: (source: Source) => boolean;
  // Main-process verifier. Model-provided evidence labels are never verdicts.
  verifyReply?: (reply: Readonly<RealtimeReplyResult>, sources: ReadonlyMap<string, Source>,
    signal: AbortSignal) => boolean | Promise<boolean>;
  materials: (query: string, signal: AbortSignal) => Promise<Source[]>;
  thirdParties: () => readonly string[];
  emit: (event: ReplyEvent) => void;
  onDiagnostic?: ReplyDiagnosticSink;
  onRetrieval?: (sample: {requestId: string; actualPath: 'bm25' | 'hybrid'; contextDigest: string}) => void;
  now?: () => number;
  local?: IEmbeddingProvider & {symmetric?: boolean; release?(): void; isReady?(): boolean};
};

export class RealtimeReplyEngine {
  private static readonly lifetimeMs = 3000;
  private readonly index: RealtimeReplyRetriever;
  private recent: Turn[] = [];
  private now = () => this.deps.now?.() ?? (this.deps.onDiagnostic ? performance.timeOrigin + performance.now() : Date.now());
  private version = 0;
  private active?: AbortController;
  private trace?: ReplyTrace;
  private request?: { turn: Turn; recent: Turn[]; prepared?: Prepared };
  private ready = false;
  private stopped = false;
  private unwatch?: () => void;
  private readonly unsubscribeModel?: () => void;
  private speaking = false;
  private speakingTimeout?: NodeJS.Timeout;
  private debounce?: NodeJS.Timeout;
  private expiry?: NodeJS.Timeout;
  private expiresAt = 0;
  private displayed?: ReplyKey;
  private candidate?: {card: ReplyCard; question: Turn; prepared: Prepared; ids: string[]; visible: boolean};

  private readonly sourceRevisions = new Map<string, number>();
  private missing = new Map<string, Turn>();
  private encoding?: {turn: Turn; task: Promise<number[]>};

  private async catchUp() {
    const local = this.deps.local;
    if (!local || this.encoding || this.stopped) return;
    while (!this.stopped && this.missing.size) {
      const turn = this.missing.values().next().value!;
      this.missing.delete(turn.id);
      try {
        const task = local.embed(turn.text);
        this.encoding = {turn,task};
        const vector = await task;
        if (this.stopped || this.index.get(turn.id) !== turn) continue;
        if (!this.index.acceptVector(turn.id,turn.revision,local.space,vector)) {
          this.missing.set(turn.id,turn);
          return;
        }
      } catch {
        if (!this.stopped && this.index.get(turn.id) === turn) this.missing.set(turn.id,turn);
        return; // Retry on another final only.
      } finally {
        this.encoding = undefined;
      }
    }
  }

  private async queryVector(question: Turn, text: string, exclude: Set<string>) {
    const local = this.deps.local;
    if (local?.name !== 'local' || local.isReady?.() === false || !this.index.caughtUp(exclude,question)) return;
    const same = local.symmetric && question.text === text;
    const cached = same && this.index.vector(question);
    if (cached) return cached;
    // Reserve the end of the shared preparation budget for ranking, authorization and serialization.
    const wait = this.expiresAt - RealtimeReplyEngine.lifetimeMs + 365 - this.now();
    if (wait <= 0) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      const task = same ? this.encoding?.turn === question ? this.encoding.task : undefined : local.embedQuery(text);
      if (!task) return;
      return await Promise.race([task,new Promise<undefined>(resolve=>{ timer=setTimeout(() => resolve(undefined),wait); })]);
    } catch { return; }
    finally { clearTimeout(timer); }
  }

  constructor(private readonly deps: ReplyDeps) {
    if (deps.local?.name === 'local') void deps.local.isAvailable().catch(() => false);
    this.unwatch = deps.watch?.(() => this.invalidate('access_changed'));
    this.unsubscribeModel = deps.llm.onModelChanged?.(() => this.invalidate('access_changed'));
    this.index = new RealtimeReplyRetriever(deps.local?.space ?? '');
  }

  changeMode(generation: string, mode: Pick<ReplyDeps,'modeId'|'thirdParties'|'materials'|'allowed'|'valid'|'watch'>): boolean {
    if (this.stopped || generation !== this.deps.sessionGeneration) return false;
    this.invalidate();
    this.unwatch?.();
    Object.assign(this.deps, mode);
    this.unwatch = mode.watch?.(() => this.invalidate('access_changed'));
    return true;
  }

  private allowed = (source: Source) => this.deps.allowed(source) &&
    (source.kind !== 'transcript' || this.index.get(source.id)?.revision === source.revision);

  // Source revisions identify replayed finals. Index revisions also track merges and identity changes.
  isDuplicate(id: string, revision: number): boolean {
    return (this.sourceRevisions.get(id) ?? -1) >= revision;
  }

  removeSource(id: string, revision = 0): void {
    this.sourceRevisions.set(id, Math.max(revision,this.sourceRevisions.get(id) ?? 0));
    const source = this.index.get(id);
    if (!source) return;
    this.index.remove(id);
    this.missing.delete(id);
    if (this.recent.includes(source)) this.recent = this.index.recentBefore(undefined,7);
    if (this.affectsRequest(source)) this.invalidate();
  }

  // Keep the request's actual inputs until expiry or retraction, including after acknowledgement.
  private affectsRequest(turn: Turn): boolean {
    const request = this.request;
    if (!request) return false;
    if (request.turn.id === turn.id || request.turn.rawSegmentIds?.includes(turn.id)) return true;
    if (turn.time <= request.turn.time) {
      const recent = this.index.recentBefore(request.turn);
      if (!this.active && !request.prepared) request.recent = recent;
      else if (request.recent.length !== recent.length || recent.some((t,i)=>t !== request.recent[i])) return true;
    }
    if (!request.prepared) return false;
    const previous = this.index.correctionPredecessor(turn.id);
    return !stillAllowed(request.prepared, this.allowed) ||
      [...request.prepared.sent.values()].some(source =>
        (source.kind === 'transcript' && source.id === previous?.id) || materialConflict(turn.text, source.text));
  }

  onFinal(turn: Turn): void {
    if (this.stopped || !turn.text.trim()) return;
    if ((this.sourceRevisions.get(turn.id) ?? -1) > turn.revision) return;
    const original = turn;
    const prior = this.index.get(turn.id);
    const revised = !!prior;
    if (this.isDuplicate(turn.id, turn.revision) && (!prior ||
        (prior.text === turn.text && prior.speaker === turn.speaker))) return;
    this.sourceRevisions.set(turn.id, turn.revision);
    for (const id of turn.rawSegmentIds ?? []) {
      if (!this.sourceRevisions.has(id)) this.sourceRevisions.set(id, 0);
    }
    if (prior) turn = {...turn, revision:Math.max(turn.revision,prior.revision+1)};
    const now = this.now();
    const finalizedAt = Math.min(now, turn.finalizedAt ?? turn.time);
    const deadline = finalizedAt + RealtimeReplyEngine.lifetimeMs;
    const revisesOlderTurn = prior && turn.time === prior.time && (prior.finalizedAt ?? prior.time) <
      this.expiresAt - RealtimeReplyEngine.lifetimeMs;
    const late = turn.historical || revisesOlderTurn || !Number.isFinite(deadline) || deadline <= now ||
      finalizedAt < this.expiresAt - RealtimeReplyEngine.lifetimeMs;
    this.index.upsert(turn);
    // A revision has the original insertion order, including when timestamps tie.
    const tail = this.recent.at(-1);
    let recent: Turn[];
    if ((prior && prior !== tail) || (tail && turn.time < tail.time)) {
      this.recent = this.index.recentBefore(undefined,7);
      recent = late ? [] : this.index.recentBefore(turn);
    } else {
      recent = (prior ? this.recent.slice(0,-1) : this.recent).slice(-6);
      this.recent = [...recent,turn];
    }
    const local = this.deps.local;
    if (local?.name === 'local') {
      this.missing.set(turn.id, turn);
      void this.catchUp();
    }
    // Keep late turns in history. They cannot answer a question that came later.
    if (late) {
      if (this.affectsRequest(turn)) this.invalidate();
      return;
    }
    if (turn.speaker === 'me') {
      clearTimeout(this.speakingTimeout);
      this.speaking = false;
      if (!isFiller(turn.text) || revised) this.invalidate();
      else this.show();
      return;
    }
    const suffix = afterWithdrawal(turn.text);
    if (suffix !== undefined && (!suffix || isFiller(suffix))) {
      this.invalidate();
      return;
    }
    const q = selectRequest(turn, this.deps.thirdParties());
    if (!q) {
      if (revised || endsRequest(turn.text.trim()) || /撤回|不用|先别|跳过|找到了/u.test(turn.text)) this.invalidate();
      return;
    }
    // A delayed final can update history without displacing an unrelated live question.
    if (deadline <= now + 350) {
      if (this.affectsRequest(turn)) this.invalidate();
      return;
    }
    this.invalidate();
    this.request = {turn:original, recent};
    if (this.deps.onDiagnostic) this.trace = new ReplyTrace(finalizedAt, this.now, this.deps.onDiagnostic);
    this.expiresAt = deadline;
    this.expiry = setTimeout(() => this.invalidate('expired'),deadline - now);
    // Timers may round fractional delays down. Recheck the original monotonic boundary.
    const request = this.request;
    const readyAt = finalizedAt + 350;
    const wake = () => {
      if (this.request !== request) return;
      const remaining = readyAt - this.now();
      if (remaining > 0) {
        this.debounce = setTimeout(wake, Math.ceil(remaining));
        return;
      }
      this.ready = true;
      void this.drain();
    };
    this.debounce = setTimeout(wake, Math.max(0, Math.ceil(readyAt - this.now())));
  }

  onSelfSpeaking(active: boolean): void {
    clearTimeout(this.speakingTimeout);
    this.speaking = active;
    if (active) this.speakingTimeout = setTimeout(() => {
      this.speaking = false;
      this.show();
    }, 3000);
    if (!active) this.show();
  }

  private async drain(): Promise<void> {
    const request = this.request;
    if (this.active || !request || !this.ready || this.stopped) return;
    const {turn: original, recent} = request;
    const indexed = this.index.get(original.id);
    if (!indexed) return;
    const question = indexed;
    this.ready = false;
    const controller = new AbortController();
    this.active = controller;
    const {signal} = controller;
    const {modeId,sessionGeneration,llm} = this.deps;
    const version = this.version;
    const trace = this.trace;
    const triggerId = trace?.requestId ?? randomUUID();
    let failure: 'preparation_error' | 'generation_error' | 'show_error' = 'preparation_error';
    try {
      if (llm.isLocalOnly() || llm.getCurrentModelExecutionKind() !== 'cloud') return trace?.finish('unavailable');
      if (!this.deps.verifyReply) return trace?.finish('verification_unavailable');
      const query = /^(这个|那个|还有呢)/u.test(question.text)
        ? [...recent.slice(-2).map(t=>t.text),question.text].join(' ') : question.text;
      const exclude = new Set([question.id,...recent.map(t=>t.id)]);
      const [materials,vector] = await Promise.all([
        this.deps.materials(query,signal),
        this.queryVector(question,query,exclude),
      ]);
      if (signal.aborted) return;
      const {turns:history,path:actualPath,overflow} = this.index.search(query,exclude,vector,question);
      if (overflow) return trace?.finish('context_rejected');
      const prepared = prepareContext({mode:modeId,current:question,recent,history,materials,allowed:this.allowed});
      if (!prepared) return trace?.finish('context_rejected');
      // The provider may wait in its limiter past a withdrawal or the deadline.
      const canSend = () => {
        if (signal.aborted || version !== this.version) return false;
        if (this.deps.valid?.(prepared.sent.values()) === false || !stillAllowed(prepared,this.allowed)) {
          trace?.finish('access_changed');
          return false;
        }
        if (this.now() < this.expiresAt) return true;
        trace?.finish('expired');
        return false;
      };
      if (!canSend()) return;
      if (llm.isLocalOnly() || llm.getCurrentModelExecutionKind() !== 'cloud') return trace?.finish('unavailable');
      request.prepared = prepared;
      // Bind the observed retrieval to the exact serialized context, without logging raw text.
      this.deps.onRetrieval?.({
        requestId:triggerId, actualPath,
        contextDigest:createHash('sha256').update(prepared.prompt.slice(prepared.prompt.lastIndexOf('\n')+1)).digest('hex'),
      });
      const remaining = this.expiresAt - this.now();
      if (signal.aborted || remaining <= 0) return trace?.finish('expired');
      failure = 'generation_error';
      trace?.mark('generationStartMs');
      const raw = await llm.generateContentStructured(prepared.prompt, {
        requestId:triggerId, providerStrategy:'selected_model_only',dataScopes:prepared.scopes,
        timingSink:trace?.timingSink,
        abortSignal:signal,canSend,qcloudRequestClass:'realtime_reply',totalTimeoutMs:remaining,maxOutputTokens:256,
      });
      if (signal.aborted || version !== this.version) return;
      trace?.mark('returnedMs');
      const reply = decodeReply(raw,prepared.sent);
      trace?.mark('validatedMs');
      if (typeof reply === 'string') return trace?.finish('protocol_rejected',reply);
      if (!reply.shouldRespond) return trace?.finish('silent');
      if (!canSend()) return;
      let verified: boolean;
      try {
        verified = await this.verify(reply, prepared, signal);
      } catch {
        return trace?.finish('verification_unavailable');
      }
      if (signal.aborted || version !== this.version) return;
      if (this.now() >= this.expiresAt) return trace?.finish('expired');
      trace?.mark('verifiedMs');
      if (!verified) return trace?.finish('verification_rejected');
      failure = 'show_error';
      const card = {triggerId,sessionGeneration,version,reply:reply.reply,expiresAt:this.expiresAt};
      this.candidate = {card,question:original,prepared,ids:reply.sourceIds,visible:false};
      this.show();
    } catch {
      // No retries or fallback providers for automatic replies.
      trace?.finish(failure);
    } finally {
      this.active = undefined;
      if (this.ready && this.request) void this.drain();
    }
  }

  private async verify(reply: RealtimeReplyResult, prepared: Prepared, signal: AbortSignal): Promise<boolean> {
    const verifyReply = this.deps.verifyReply;
    if (signal.aborted || !verifyReply) return false;
    let onAbort: (() => void) | undefined;
    const cancelled = new Promise<false>(resolve => {
      onAbort = () => resolve(false);
      signal.addEventListener('abort', onAbort, {once:true});
    });
    try {
      const approved = await Promise.race([verifyReply(reply, prepared.sent, signal), cancelled]);
      if (approved !== true || signal.aborted) return false;
      return reply.evidence !== 'confirmed' || reply.sourceIds.every(id => {
        const source = prepared.sent.get(id);
        return !!source && this.isCurrentQuote(source, prepared);
      });
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  private isCurrentQuote(source: Source, prepared: Prepared): boolean {
    if (this.index.hasLaterConflict(source)) return false;
    const references = [...prepared.sent.values()].filter(other => other.kind === 'reference_files' && other !== source);
    if (!references.length) return true;
    const cited = indexMaterial(source.text);
    return !references.some(other => {
      // Only positions within the same document revision have a known order.
      if (source.kind === 'reference_files' && source.id === other.id && source.revision === other.revision &&
          source.chunkIndex !== undefined && other.chunkIndex !== undefined) {
        return other.chunkIndex > source.chunkIndex && indexedMaterialConflict(indexMaterial(other.text),cited);
      }
      const alternative = indexMaterial(other.text);
      return indexedMaterialConflict(alternative,cited) || indexedMaterialConflict(cited,alternative);
    });
  }

  private show(): void {
    const c = this.candidate;
    if (!c || c.visible || this.speaking) return;
    if (this.deps.valid?.(c.prepared.sent.values()) === false || !stillAllowed(c.prepared,this.allowed)) return this.trace?.finish('access_changed');
    if (this.now() >= c.card.expiresAt) return this.trace?.finish('expired');
    c.visible = true;
    const {sessionGeneration,triggerId,version} = c.card;
    this.trace?.mark('showMs');
    this.deps.emit({type:'show',key:{sessionGeneration,triggerId,version}});
  }

  private matchesCard(key: ReplyKey): boolean {
    const c = this.candidate;
    return !!c?.visible && key.sessionGeneration === c.card.sessionGeneration && key.version === this.version &&
      key.triggerId === c.card.triggerId;
  }

  noteHiddenReply(key: ReplyKey, stage: ReplyWindowStage): void {
    if (this.trace && this.matchesCard(key)) this.trace.noteHidden(stage);
  }

  private checkedAt(key: ReplyKey, stage: 'readMs' | 'ackAttemptMs'): number | null {
    const c = this.candidate;
    if (!c || !this.matchesCard(key)) return null;
    this.trace?.mark(stage);
    if (this.deps.valid?.(c.prepared.sent.values()) === false || !stillAllowed(c.prepared,this.allowed)) {
      this.trace?.finish('access_changed');
      return null;
    }
    const now = this.now();
    if (now >= c.card.expiresAt) {
      this.trace?.finish('expired');
      return null;
    }
    return now;
  }

  read(key: ReplyKey): ReplyCard | null {
    return this.checkedAt(key,'readMs') === null ? null : this.candidate!.card;
  }

  ack(key: ReplyKey, accept?: (item: ShownReply) => boolean): ShownReply | null {
    const c = this.candidate;
    const shownAt = this.checkedAt(key,'ackAttemptMs');
    if (!c || shownAt === null) return null;
    clearTimeout(this.expiry);
    this.displayed = key;
    this.candidate = undefined;
    const sources = c.ids.map(id => {
      const {id:sourceId,revision,kind,chunkIndex} = c.prepared.sent.get(id)!;
      const sourceRevision = kind === 'transcript' ? this.sourceRevisions.get(sourceId) ?? revision : revision;
      return {id:sourceId,revision:sourceRevision,kind,...(chunkIndex === undefined ? {} : {chunkIndex})};
    });
    const item = {...c.card,question:c.question,shownAt,sources};
    const trace = this.trace;
    let accepted = false;
    try {
      accepted = !accept || accept(item);
      return accepted ? item : null;
    } finally {
      if (accepted) trace?.mark('ackMs');
      trace?.finish(accepted ? 'acknowledged' : 'ack_rejected');
    }
  }

  invalidate(reason: 'cancelled' | 'expired' | 'access_changed' = 'cancelled'): void {
    const trace = this.trace;
    this.trace = undefined;
    this.version++;
    this.expiresAt = 0;
    this.active?.abort();
    clearTimeout(this.debounce);
    clearTimeout(this.expiry);
    this.request = undefined;
    this.ready = false;
    const c = this.candidate;
    this.candidate = undefined;
    if (reason !== 'expired') trace?.finish(reason);
    else if (c && !c.visible && this.speaking) trace?.finish('speaking');
    else trace?.expire();
    const key = this.displayed ?? (c?.visible ? c.card : undefined);
    this.displayed = undefined;
    if (key) {
      const {sessionGeneration,triggerId,version} = key;
      this.deps.emit({type:'retract',key:{sessionGeneration,triggerId,version}});
    }
  }

  stop(): void {
    clearTimeout(this.speakingTimeout);
    this.stopped = true;
    this.unsubscribeModel?.();
    this.unwatch?.();
    this.unwatch = undefined;
    this.invalidate();
    this.index.clear();
    this.missing.clear();
    this.sourceRevisions.clear();
    this.deps.local?.release?.();
    this.recent = [];
  }
}
