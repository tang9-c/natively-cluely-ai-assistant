import { tokenizeForLexicalSearch } from '../../rag/RagLexical';
import { correction, correctsEarlier, explicitField, oppositeFacts, type Turn } from './RealtimeReplyPolicy';

type Entry = { turn: Turn; terms: Map<string, number>; length: number; vector?: number[] };
export const rrfScore = (ranks: number[]) => ranks.reduce((sum, rank) => sum + 1 / (60 + rank), 0);

function normalize(vector: number[]) {
  if (vector.length !== 384 || !vector.every(Number.isFinite)) return;
  const norm = Math.hypot(...vector);
  return norm ? vector.map(v => v / norm) : undefined;
}

export class RealtimeReplyRetriever {
  private entries = new Map<string, Entry>();
  private frequency = new Map<string, number>();
  private length = 0;

  constructor(private readonly space: string) {}

  get(id: string) { return this.entries.get(id)?.turn; }

  latest(matches: (turn: Turn) => boolean): Turn | undefined {
    let latest: Turn | undefined;
    for (const {turn} of this.entries.values()) {
      if (matches(turn) && (!latest || turn.time >= latest.time)) latest = turn;
    }
    return latest;
  }

  upsert(turn: Turn): void {
    if ((this.get(turn.id)?.revision ?? -1) >= turn.revision) return;
    this.remove(turn.id);
    const tokens = tokenizeForLexicalSearch(turn.text);
    const terms = new Map<string, number>();
    for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
    for (const token of terms.keys()) this.frequency.set(token, (this.frequency.get(token) ?? 0) + 1);
    this.length += tokens.length;
    this.entries.set(turn.id, {turn, terms, length: tokens.length});
  }

  remove(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.length -= entry.length;
    for (const token of entry.terms.keys()) {
      const count = this.frequency.get(token)! - 1;
      if (count) this.frequency.set(token, count);
      else this.frequency.delete(token);
    }
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
    this.frequency.clear();
    this.length = 0;
  }

  acceptVector(id: string, revision: number, space: string, vector: number[]): boolean {
    const entry = this.entries.get(id);
    if (!entry || entry.turn.revision !== revision || space !== this.space) return false;
    const valid = normalize(vector);
    if (!valid) return false;
    entry.vector = valid;
    return true;
  }

  caughtUp(exclude: ReadonlySet<string>): boolean {
    for (const {turn,vector} of this.entries.values()) {
      if (!exclude.has(turn.id) && !vector) return false;
    }
    return true;
  }

  search(query: string, exclude: ReadonlySet<string>, queryVector?: number[]) {
    const docs = [...this.entries.values()].filter(e => !exclude.has(e.turn.id));
    const vector = queryVector && docs.every(e => e.vector) ? normalize(queryVector) : undefined;
    const terms = new Set(tokenizeForLexicalSearch(query));
    const n = this.entries.size;
    const avg = this.length / n || 1;
    const ranks = new Map<Turn, number[]>();
    function rank(score: (entry: Entry) => number) {
      docs.map(e => ({turn:e.turn, score:score(e)})).filter(x => x.score > 0)
        .sort((a,b) => b.score - a.score || b.turn.time - a.turn.time)
        .slice(0,30).forEach(({turn},i) => ranks.set(turn,[...(ranks.get(turn) ?? []), i+1]));
    }
    rank(doc => {
      let score = 0;
      for (const term of terms) {
        const tf = doc.terms.get(term);
        if (!tf) continue;
        const idf = Math.log((n + 1) / (this.frequency.get(term)! + 0.5));
        score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * doc.length / avg));
      }
      return score;
    });
    if (vector) rank(doc => vector.reduce((sum,v,i) => sum + v * doc.vector![i],0));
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
      for (const other of ordered) {
        if (other !== turn && oppositeFacts(turn.text,other.text)) chosen.add(other);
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
    return {path: vector ? 'hybrid' as const : 'bm25' as const, turns: ordered.filter(t=>chosen.has(t))};
  }
}
