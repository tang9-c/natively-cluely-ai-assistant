import { tokenizeForLexicalSearch } from '../../rag/RagLexical';
import type { Turn } from './RealtimeReplyPolicy';

type Entry = { order: number; turn: Turn; terms: Map<string, number>; length: number; vector?: number[] };
const RANK_LIMIT = 30;
const HISTORY_LIMIT = 6;
export const rrfScore = (ranks: number[]) => ranks.reduce((sum, rank) => sum + 1 / (60 + rank), 0);

function normalize(vector: number[]) {
  if (vector.length !== 384 || !vector.every(Number.isFinite)) return;
  const norm = Math.hypot(...vector);
  return norm ? vector.map(v => v / norm) : undefined;
}

function bm25(docs: Entry[], query: string) {
  // Only lexical scores are shared. Each eligible turn still contributes to document frequency.
  type Group = {doc: Entry; count: number; score: number};
  const groups = new Map<string, Group>();
  let total = 0;
  for (const doc of docs) {
    total += doc.length;
    const group = groups.get(doc.turn.text);
    if (group) group.count++;
    else groups.set(doc.turn.text,{doc,count:1,score:0});
  }
  const hits = new Map<string, Group[]>();
  for (const term of tokenizeForLexicalSearch(query)) if (!hits.has(term)) hits.set(term,[]);
  // Intersect on the smaller vocabulary, then accumulate in the original query order.
  for (const group of groups.values()) {
    const terms = group.doc.terms;
    if (terms.size < hits.size) {
      for (const term of terms.keys()) hits.get(term)?.push(group);
    } else {
      for (const [term,list] of hits) if (terms.has(term)) list.push(group);
    }
  }
  const avg = total / docs.length || 1;
  for (const [term,list] of hits) {
    if (!list.length) continue;
    const count = list.reduce((sum,g)=>sum+g.count,0);
    const idf = Math.log((docs.length+1)/(count+0.5));
    for (const group of list) {
      const tf = group.doc.terms.get(term)!;
      group.score += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * group.doc.length / avg));
    }
  }
  return groups;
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

  private compareTime(a: Turn, b: Turn): number {
    return a.time - b.time || (this.entries.get(a.id)?.order ?? 0) - (this.entries.get(b.id)?.order ?? 0);
  }

  sortChronologically(turns: Turn[]): Turn[] {
    return turns.sort((a,b)=>this.compareTime(a,b));
  }

  recentBefore(boundary?: Turn, limit = 6): Turn[] {
    if (limit <= 0) return [];
    const latest: Turn[] = [];
    for (const entry of this.entries.values()) {
      if (!this.before(entry,boundary)) continue;
      if (latest.length === limit && this.compareTime(entry.turn,latest[0]) <= 0) continue;
      let i = latest.length;
      while (i > 0 && this.compareTime(entry.turn,latest[i-1]) < 0) i--;
      latest.splice(i,0,entry.turn);
      if (latest.length > limit) latest.shift();
    }
    return latest;
  }

  upsert(turn: Turn): void {
    if ((this.get(turn.id)?.revision ?? -1) >= turn.revision) return;
    const order = this.entries.get(turn.id)?.order ?? this.nextOrder++;
    turn.order = order;
    const tokens = tokenizeForLexicalSearch(turn.text);
    const terms = new Map<string, number>();
    for (const token of tokens) terms.set(token, (terms.get(token) ?? 0) + 1);
    this.entries.set(turn.id, {order,turn,terms,length:tokens.length});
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

  hasVector(exclude: ReadonlySet<string>, boundary?: Turn): boolean {
    for (const entry of this.entries.values()) {
      if (entry.vector && !exclude.has(entry.turn.id) && this.before(entry,boundary)) return true;
    }
    return false;
  }

  search(query: string, exclude: ReadonlySet<string>, queryVector?: number[], boundary?: Turn) {
    const docs = [...this.entries.values()].filter(e => !exclude.has(e.turn.id) && this.before(e,boundary));
    const vector = docs.length > 0 && queryVector && docs.some(e => e.vector) ? normalize(queryVector) : undefined;
    const scores = bm25(docs,query);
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
      return best[0]?.turn;
    }
    const lexicalFirst = rank(doc=>scores.get(doc.turn.text)!.score);
    const vectorFirst = vector && rank(doc => {
      const item = doc.vector;
      if (!item) return 0;
      let sum = 0;
      for (let i=0; i<vector.length; i++) sum += vector[i] * item[i];
      return sum;
    });
    const top = [...ranks].sort(([a,x],[b,y]) => rrfScore(y)-rrfScore(x) || b.time-a.time).slice(0,HISTORY_LIMIT);
    const turns = top.map(([turn])=>turn);
    // With incomplete vectors, a lexical leader must survive the extra rank votes.
    if (vectorFirst && lexicalFirst && docs.some(doc => !doc.vector) && !turns.includes(lexicalFirst)) {
      turns.pop();
      turns.push(lexicalFirst);
    }
    const path = vectorFirst ? 'hybrid' as const : 'bm25' as const;
    const lexicalFirstId = lexicalFirst && turns.includes(lexicalFirst) ? lexicalFirst.id : undefined;
    return {path,turns:this.sortChronologically(turns),lexicalFirstId};
  }
}
