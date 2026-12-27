import { tokenizeForLexicalSearch } from '../../rag/RagLexical';
import { correction, correctsEarlier, explicitField, indexFact, indexedConflict, type Turn } from './RealtimeReplyPolicy';

type Entry = { fact: ReturnType<typeof indexFact>; order: number; turn: Turn; terms: Map<string, number>; length: number; vector?: number[] };
const RANK_LIMIT = 30;
export const rrfScore = (ranks: number[]) => ranks.reduce((sum, rank) => sum + 1 / (60 + rank), 0);

function normalize(vector: number[]) {
  if (vector.length !== 384 || !vector.every(Number.isFinite)) return;
  const norm = Math.hypot(...vector);
  return norm ? vector.map(v => v / norm) : undefined;
}

export class RealtimeReplyRetriever {
  private entries = new Map<string, Entry>();
  private nextOrder = 0;

  constructor(private readonly space: string) {}

  get(id: string) { return this.entries.get(id)?.turn; }

  vector(turn: Turn) {
    const entry = this.entries.get(turn.id);
    return entry?.turn === turn ? entry.vector : undefined;
  }

  private before(entry: Entry, boundary?: Turn) {
    if (!boundary) return true;
    return entry.turn.time < boundary.time || (entry.turn.time === boundary.time &&
      entry.order < (this.entries.get(boundary.id)?.order ?? 0));
  }

  // Only needed for late insertion, correction or removal. Ordinary appends use the bounded recent window.
  recentBefore(boundary?: Turn, limit = 6) {
    return [...this.entries.values()].filter(e=>this.before(e,boundary))
      .sort((a,b)=>a.turn.time-b.turn.time || a.order-b.order).slice(-limit).map(e=>e.turn);
  }

  upsert(turn: Turn): void {
    if ((this.get(turn.id)?.revision ?? -1) >= turn.revision) return;
    const order = this.entries.get(turn.id)?.order ?? this.nextOrder++;
    const tokens = tokenizeForLexicalSearch(turn.text);
    const terms = new Map<string, number>();
    for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
    this.entries.set(turn.id, {fact:indexFact(turn.text),order,turn,terms,length:tokens.length});
  }

  remove(id: string) { this.entries.delete(id); }

  clear() { this.entries.clear(); }

  acceptVector(id: string, revision: number, space: string, vector: number[]): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.turn.revision !== revision || space !== this.space) return false;
    const valid = normalize(vector);
    if (!valid) return false;
    entry.vector = valid;
    return true;
  }

  caughtUp(exclude: ReadonlySet<string>, boundary?: Turn): boolean {
    for (const entry of this.entries.values()) {
      if (!entry.vector && !exclude.has(entry.turn.id) && this.before(entry,boundary)) return false;
    }
    return true;
  }

  search(query: string, exclude: ReadonlySet<string>, queryVector?: number[], boundary?: Turn) {
    const docs = [...this.entries.values()].filter(e => !exclude.has(e.turn.id) && this.before(e,boundary));
    const vector = docs.length > 0 && queryVector && docs.every(e => e.vector) ? normalize(queryVector) : undefined;
    const terms = new Set(tokenizeForLexicalSearch(query));
    const n = docs.length;
    const avg = docs.reduce((sum,e)=>sum+e.length,0) / n || 1;
    const idf = new Map<string, number>();
    for (const term of terms) {
      const count = docs.reduce((k,e)=>k+Number(e.terms.has(term)),0);
      idf.set(term,Math.log((n+1)/(count+0.5)));
    }
    const ranks = new Map<Turn, number[]>();
    function rank(score: (entry: Entry) => number) {
      const best: {turn: Turn; score: number}[] = [];
      function ahead(value: number, turn: Turn, i: number) {
        return value > best[i].score || (value === best[i].score && turn.time > best[i].turn.time);
      }
      for (const doc of docs) {
        const value = score(doc);
        if (!(value > 0)) continue;
        const {turn} = doc;
        if (best.length === RANK_LIMIT && !ahead(value,turn,RANK_LIMIT - 1)) continue;
        // Insert after equal scores and timestamps to preserve the stable sort order.
        let lo = 0, hi = best.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (ahead(value,turn,mid)) hi = mid;
          else lo = mid + 1;
        }
        if (best.length === RANK_LIMIT) best.pop();
        best.splice(lo,0,{turn,score:value});
      }
      best.forEach(({turn},i) => ranks.set(turn,[...(ranks.get(turn) ?? []), i+1]));
    }
    rank(doc => {
      let score = 0;
      for (const term of terms) {
        const tf = doc.terms.get(term);
        if (!tf) continue;
        score += idf.get(term)! * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / avg));
      }
      return score;
    });
    if (vector) rank(doc => {
      const item = doc.vector!;
      let sum = 0;
      for (let i=0; i<vector.length; i++) sum += vector[i] * item[i];
      return sum;
    });
    const top = [...ranks].sort(([a,x],[b,y]) => rrfScore(y)-rrfScore(x) || b.time-a.time).slice(0,6);
    const chosen = new Set(top.map(([turn]) => turn));
    const ordered = docs.map(d=>d.turn).sort((a,b)=>a.time-b.time);
    // A replacement price/date may have no lexical overlap with a query for the old value.
    const fields = new Set([...chosen].map(t=>explicitField(t.text)?.[1]).filter(Boolean));
    for (let i=ordered.length-1; fields.size && i>=0; i--) {
      const field = explicitField(ordered[i].text)?.[1];
      if (field && fields.delete(field)) chosen.add(ordered[i]);
    }
    for (const [turn] of top) {
      const fact = this.entries.get(turn.id)!.fact;
      for (const other of docs) {
        if (other.turn !== turn && indexedConflict(fact,other.fact)) chosen.add(other.turn);
      }
    }
    for (let i=1; i<ordered.length; i++) {
      const current = ordered[i], previous = ordered[i-1];
      if (!correction.test(current.text)) continue;
      if (chosen.has(previous) || chosen.has(current) ||
          top.some(([turn]) => turn.time <= current.time && turn !== current && correctsEarlier(current.text, turn.text))) {
        chosen.add(previous);
        chosen.add(current);
      }
    }
    return {overflow: chosen.size > 6, path: vector ? 'hybrid' as const : 'bm25' as const, turns: chosen.size > 6 ? [] : ordered.filter(t=>chosen.has(t))};
  }
}
