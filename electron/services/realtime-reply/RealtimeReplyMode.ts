import { createHash } from 'node:crypto';
import { readFileSync, watchFile, unwatchFile } from 'node:fs';
import type { ModesManager } from '../ModesManager';
import { MaterialRagRetriever } from '../knowledge/MaterialRagRetriever';
import { chunkReferenceText } from '../knowledge/ReferenceTextChunker';
import type { Source } from './RealtimeReplyPolicy';

// Main-process isolation fixture only. Neither renderer metadata nor document text can grant publication.
type Grant = {
  modeId: string;
  revision: number;
  role?: string;
  goal?: string;
  terms?: string[];
  thirdParties?: string[];
  publish?: {id: string; sha256: string}[];
};

function isolated(): boolean {
  return process.env.CUEUP_R2_ISOLATED === '1' && process.env.ELECTRON_E2E === '1' &&
      process.env.ELECTRON_E2E_SKIP_AUDIO_START === '1';
}

function grantFile(): string | undefined {
  return isolated() ? process.env.CUEUP_R2_GRANTS_FILE : undefined;
}

function validGrant(g: unknown): g is Grant {
  if (!g || typeof g !== 'object') return false;
  const grant = g as Grant;
  if (typeof grant.modeId !== 'string' || !grant.modeId ||
      !Number.isSafeInteger(grant.revision) || grant.revision < 1 ||
      [grant.role, grant.goal].some(x => x !== undefined && typeof x !== 'string') ||
      [grant.terms, grant.thirdParties].some(a => a !== undefined &&
        (!Array.isArray(a) || a.some(x => typeof x !== 'string' || !x.trim()))) ||
      (grant.publish !== undefined && (!Array.isArray(grant.publish) ||
        grant.publish.some(p => !p || typeof p.id !== 'string' || !p.id || typeof p.sha256 !== 'string')))) {
    return false;
  }
  return !grant.publish || new Set(grant.publish.map(p => p.id)).size === grant.publish.length;
}

function readGrant(modeId: string): Grant | undefined {
  const file = grantFile();
  if (!file) return;
  try {
    const grants: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(grants)) return;
    const matches = grants.filter(g => validGrant(g) && g.modeId === modeId);
    if (matches.length !== 1) return;
    return matches[0];
  } catch { return; }
}

export function replyMode(modeId: string, template: string, modes: ModesManager, canRead: () => boolean) {
  const isolatedMode = isolated();
  // Main-process isolation fixture only. Production grants are read fresh on every use.
  const snapshot = isolatedMode ? readGrant(modeId) : undefined;
  const current = () => isolatedMode
    ? JSON.stringify(readGrant(modeId)) === JSON.stringify(snapshot)
    : true;
  const activeGrant = (): Grant | undefined => {
    if (isolatedMode) return current() ? snapshot : undefined;
    try {
      const g = modes.getRealtimeReplyGrant?.(modeId);
      return validGrant(g) && g.modeId === modeId ? g : undefined;
    } catch { return undefined; }
  };
  // Derived local index keyed by the grant's file version; every use still rechecks the active grant and file hash.
  const chunksByFile = new Map<string, {sha256: string; chunks: readonly string[]}>();
  const retriever = new MaterialRagRetriever(null);
  const chunksFor = (file: {id: string; content: string}, sha256: string) => {
    const cached = chunksByFile.get(file.id);
    if (cached?.sha256 === sha256) return cached.chunks;
    const chunks = chunkReferenceText(file.content);
    chunksByFile.set(file.id, {sha256, chunks});
    return chunks;
  };
  function valid(sources: Iterable<Source> = []) {
    try {
      const refs = [...sources].filter(s => s.kind === 'reference_files');
      if (!refs.length) {
        const active = modes.getActiveMode();
        return active?.id === modeId && active.templateType === template && current();
      }
      const grant = activeGrant();
      if (!grant) return false;
      const ids = new Set(files(grant).map(({file}) => file.id));
      return refs.every(s => s.revision === grant.revision && ids.has(s.id));
    } catch { return false; }
  }
  function files(grant = activeGrant()) {
    const publish = grant?.publish ?? [];
    if (!grant || !publish.length || !canRead() || !current()) return [];
    const mode = modes.getActiveMode();
    if (!mode || mode.id !== modeId || mode.templateType !== template) return [];
    return modes.getContextReferenceFiles(mode).flatMap(file => {
      const permission = publish.find(p => p.id === file.id);
      if (file.modeId !== modeId || !permission) return [];
      const sha256 = createHash('sha256').update(file.content).digest('hex');
      return sha256 === permission.sha256 ? [{file, sha256}] : [];
    });
  }
  return {
    modeId: snapshot ? JSON.stringify({template,role:snapshot.role,goal:snapshot.goal,terms:snapshot.terms}) : template,
    thirdParties: () => activeGrant()?.thirdParties ?? [],
    valid,
    permitted: (source: Source) => valid([source]),
    watch(invalidate: () => void, refreshGrant = invalidate) {
      const off = modes.onContextChanged?.(id => { if (!id || id === modeId) invalidate(); });
      const file = grantFile();
      // A missing grant may be created later. Ignore stat notifications for the same snapshot.
      let active = true;
      const changed = () => { if (active && !current()) refreshGrant(); };
      if (file) {
        watchFile(file, {persistent:false,interval:100}, changed);
        // The first stat may already include an edit made since readGrant().
        queueMicrotask(changed);
      }
      return () => {
        active = false;
        off?.();
        if (file) unwatchFile(file, changed);
      };
    },
    materials: async (query: string, signal: AbortSignal): Promise<Source[]> => {
      const grant = activeGrant();
      if (!grant || signal.aborted) return [];
      const sources = files(grant).map(({file: f, sha256}) => ({id:f.id,title:f.fileName,text:f.content,
        chunks:chunksFor(f, sha256),modeId,scope:'mode' as const}));
      if (!sources.length) return [];
      // No embedding pipeline: lexical retrieval cannot fall back to cloud embeddings.
      const {chunks} = await retriever.retrieve({
        query, sources, signal, filters:{modeId,scopes:['mode']}, format:'none', tokenBudget:2000,
      });
      if (!chunks.length || signal.aborted) return [];
      return chunks.map(({sourceId, chunkIndex, text}) =>
        ({kind:'reference_files',id:sourceId,revision:grant.revision,chunkIndex,text}));
    },
  };
}
