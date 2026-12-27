import { tokenizeForLexicalSearch } from '../../rag/RagLexical';
import { indexMaterial, indexedMaterialConflict, type Source, type Turn } from './RealtimeReplyPolicy';

type Entry = { material: ReturnType<typeof indexMaterial>; order: number; turn: Turn; terms: Map<string, number>; length: number; vector?: number[] };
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

  correctionPredecessor(id: string): Turn | undefined {
    const entry = this.entries.get(id);
    if (!entry?.material.parts[0]?.correction) return;
    let previous: Entry | undefined;
    for (const other of this.entries.values()) {
      if (this.before(other,entry.turn) && (!previous || this.before(previous,other.turn))) previous = other;
    }
    return previous?.turn;
  }

  hasLaterConflict(source: Source): boolean {
    const cited = source.kind === 'transcript' ? this.entries.get(source.id) : undefined;
    if (source.kind === 'transcript' && cited?.turn.revision !== source.revision) return true;
    const material = cited?.material ?? indexMaterial(source.text);
    let next: Entry | undefined;
    for (const entry of this.entries.values()) {
      if (cited && !this.before(cited,entry.turn)) continue;
      if (indexedMaterialConflict(entry.material,material)) return true;
      if (cited && (!next || this.before(entry,next.turn))) next = entry;
    }
    return next?.material.parts[0]?.correction === true;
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
    this.entries.set(turn.id, {material:indexMaterial(turn.text),order,turn,terms,length:tokens.length});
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
    }
    rank(doc=>scores.get(doc.turn.text)!.score);
    if (vector) rank(doc => {
      const item = doc.vector!;
      let sum = 0;
      for (let i=0; i<vector.length; i++) sum += vector[i] * item[i];
      return sum;
    });
    const top = [...ranks].sort(([a,x],[b,y]) => rrfScore(y)-rrfScore(x) || b.time-a.time).slice(0,HISTORY_LIMIT);
    const path = vector ? 'hybrid' as const : 'bm25' as const;
    if (!top.length) return {overflow:false,path,turns:[]};
    const ordered = docs.sort((a,b)=>a.turn.time-b.turn.time || a.order-b.order);
    const seeds = new Set(top.map(([turn])=>turn));
    const chosen = new Set<number>();
    const latest = new Map<string, number>();
    for (let i=0; i<ordered.length; i++) {
      if (seeds.has(ordered[i].turn)) chosen.add(i);
      for (const {field} of ordered[i].material.parts) if (field) latest.set(field[1],i);
    }
    // Set iteration visits each newly recovered source once, including correction predecessors.
    for (const i of chosen) {
      for (const {field} of ordered[i].material.parts) {
        if (field) chosen.add(latest.get(field[1])!);
        if (chosen.size > HISTORY_LIMIT) return {overflow:true,path,turns:[]};
      }
      for (let j=0; j<ordered.length; j++) {
        if (chosen.has(j)) continue;
        const first = Math.min(i,j), last = Math.max(i,j);
        const later = ordered[last].material;
        if ((last === first+1 && later.parts[0]?.correction) ||
            indexedMaterialConflict(later,ordered[first].material)) {
          chosen.add(j);
          if (chosen.size > HISTORY_LIMIT) return {overflow:true,path,turns:[]};
        }
      }
    }
    return {overflow:false,path,turns:[...chosen].sort((a,b)=>a-b).map(i=>ordered[i].turn)};
  }
}
