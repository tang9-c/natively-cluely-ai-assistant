import { createHash } from 'node:crypto';
import { readFileSync, watchFile, unwatchFile } from 'node:fs';
import type { ModesManager } from '../ModesManager';
import { MaterialRagRetriever } from '../knowledge/MaterialRagRetriever';
import { chunkReferenceText } from '../knowledge/ReferenceTextChunker';
import { indexMaterial, indexedMaterialConflict, type Source } from './RealtimeReplyPolicy';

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

function grantFile(): string | undefined {
  if (process.env.CUEUP_R2_ISOLATED === '1' && process.env.ELECTRON_E2E === '1' &&
      process.env.ELECTRON_E2E_SKIP_AUDIO_START === '1') return process.env.CUEUP_R2_GRANTS_FILE;
}

function readGrant(modeId: string): Grant | undefined {
  const file = grantFile();
  if (!file) return;
  try {
    const grants: Grant[] = JSON.parse(readFileSync(file, 'utf8'));
    const matches = grants.filter(g => g.modeId === modeId);
    if (matches.length !== 1) return;
    const g = matches[0];
    if (!Number.isSafeInteger(g.revision) || g.revision < 1 ||
        [g.role, g.goal].some(x => x !== undefined && typeof x !== 'string') ||
        [g.terms, g.thirdParties].some(a => a !== undefined &&
          (!Array.isArray(a) || a.some(x => typeof x !== 'string' || !x.trim()))) ||
        (g.publish !== undefined && (!Array.isArray(g.publish) ||
          g.publish.some(p => typeof p.id !== 'string' || typeof p.sha256 !== 'string')))) return;
    return g;
  } catch { return; }
}

export function replyMode(modeId: string, template: string, modes: ModesManager, canRead: () => boolean) {
  const grant = readGrant(modeId);
  const current = () => JSON.stringify(readGrant(modeId)) === JSON.stringify(grant);
  function valid(sources: Iterable<Source> = []) {
    try {
      const refs = [...sources].filter(s => s.kind === 'reference_files');
      if (!refs.length) {
        const active = modes.getActiveMode();
        return active?.id === modeId && active.templateType === template && current();
      }
      const ids = new Set(files().map(file => file.id));
      return refs.every(s => s.revision === grant?.revision && ids.has(s.id));
    } catch { return false; }
  }
  function files() {
    if (!grant?.publish?.length || !canRead() || !current()) return [];
    const mode = modes.getActiveMode();
    if (!mode || mode.id !== modeId || mode.templateType !== template) return [];
    return modes.getContextReferenceFiles(mode).filter(file => {
      const permission = grant.publish?.find(p => p.id === file.id);
      return file.modeId === modeId && permission &&
        createHash('sha256').update(file.content).digest('hex') === permission.sha256;
    });
  }
  return {
    modeId: grant ? JSON.stringify({template,role:grant.role,goal:grant.goal,terms:grant.terms}) : template,
    thirdParties: () => grant?.thirdParties ?? [],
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
      if (!grant || signal.aborted) return [];
      // Keep derived data scoped to this authorized read, including when the grant changes.
      const sources = files().map(f => ({id:f.id,title:f.fileName,text:f.content,
        chunks:chunkReferenceText(f.content),modeId,scope:'mode' as const}));
      if (!sources.length) return [];
      // No embedding pipeline: lexical retrieval cannot fall back to cloud embeddings.
      const {chunks} = await new MaterialRagRetriever(null).retrieve({
        query, sources, signal, filters:{modeId,scopes:['mode']}, format:'none', tokenBudget:2000,
      });
      if (!chunks.length || signal.aborted) return [];
      const selected = chunks.map(c => ({...c, material:indexMaterial(c.text)}));
      const results: Source[] = [];
      let scanned = 0;
      for (const file of sources) {
        // A corrected value need not match a query for the old value.
        for (const [chunkIndex, text] of file.chunks.entries()) {
          if (++scanned % 32 === 0) {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (signal.aborted) return [];
          }
          let parsed: ReturnType<typeof indexMaterial> | undefined;
          const related = selected.some(c => {
            if (c.sourceId === file.id && chunkIndex <= c.chunkIndex) return chunkIndex === c.chunkIndex;
            parsed ??= indexMaterial(text);
            return indexedMaterialConflict(parsed,c.material) ||
              (c.sourceId !== file.id && indexedMaterialConflict(c.material,parsed));
          });
          if (related) results.push({kind:'reference_files',id:file.id,revision:grant.revision,chunkIndex,text});
        }
      }
      return results;
    },
  };
}
