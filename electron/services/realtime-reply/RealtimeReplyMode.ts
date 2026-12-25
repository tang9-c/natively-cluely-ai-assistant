import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ModesManager } from '../ModesManager';
import { MaterialRagRetriever } from '../knowledge/MaterialRagRetriever';
import { chunkReferenceText } from '../knowledge/ReferenceTextChunker';
import { materialConflict, type Source } from './RealtimeReplyPolicy';

// Main-process isolation fixture only. Neither renderer metadata nor document text can grant publication.
type Grant = {
  modeId: string;
  revision: number;
  role?: string;
  terms?: string[];
  thirdParties?: string[];
  publish?: {id: string; sha256: string}[];
};

function readGrant(modeId: string): Grant | undefined {
  const file = process.env.CUEUP_R2_GRANTS_FILE;
  if (!file || process.env.CUEUP_R2_ISOLATED !== '1' || process.env.ELECTRON_E2E !== '1' ||
      process.env.ELECTRON_E2E_SKIP_AUDIO_START !== '1') return;
  try {
    const grants: Grant[] = JSON.parse(readFileSync(file, 'utf8'));
    const matches = grants.filter(g => g.modeId === modeId);
    if (matches.length !== 1) return;
    const g = matches[0];
    if (!Number.isSafeInteger(g.revision) || g.revision < 1 ||
        (g.role !== undefined && typeof g.role !== 'string') ||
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
    modeId: grant ? JSON.stringify({template,role:grant.role,terms:grant.terms}) : template,
    thirdParties: () => grant?.thirdParties ?? [],
    valid: current,
    permitted: (source: Source) => {
      try {
        return source.revision === grant?.revision && files().some(f => f.id === source.id);
      } catch { return false; }
    },
    materials: async (query: string, signal: AbortSignal): Promise<Source[]> => {
      if (!grant || signal.aborted) return [];
      const sources = files().map(f => ({id:f.id,title:f.fileName,text:f.content,modeId,scope:'mode' as const}));
      if (!sources.length) return [];
      // No embedding pipeline: lexical retrieval cannot fall back to cloud embeddings.
      const {chunks} = await new MaterialRagRetriever(null).retrieve({
        query, sources, filters:{modeId,scopes:['mode']}, format:'none', tokenBudget:2000,
      });
      const results: Source[] = [];
      for (const file of sources) {
        const selected = chunks.filter(c => c.sourceId === file.id);
        // A corrected value need not match a query for the old value.
        for (const [chunkIndex, text] of chunkReferenceText(file.text).entries()) {
          const related = selected.some(c => c.chunkIndex === chunkIndex ||
            (chunkIndex > c.chunkIndex && materialConflict(text, c.text))) ||
            chunks.some(c => c.sourceId !== file.id && (materialConflict(text,c.text) || materialConflict(c.text,text)));
          if (related) results.push({kind:'reference_files',id:file.id,revision:grant.revision,chunkIndex,text});
        }
      }
      return results;
    },
  };
}
