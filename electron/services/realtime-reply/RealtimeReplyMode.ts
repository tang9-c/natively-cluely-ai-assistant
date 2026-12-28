import { createHash } from 'node:crypto';
import type { ModesManager, RealtimeReplyGrant } from '../ModesManager';
import { MaterialRagRetriever, type MaterialRagSource } from '../knowledge/MaterialRagRetriever';
import { chunkReferenceText } from '../knowledge/ReferenceTextChunker';
import type { Source } from './RealtimeReplyPolicy';

export function replyMode(modeId: string, template: string, modes: ModesManager, canRead: () => boolean) {
  const activeGrant = () => {
    const grant = modeId ? modes.getRealtimeReplyGrant(modeId) : undefined;
    return grant?.modeId === modeId ? grant : undefined;
  };
  const retriever = new MaterialRagRetriever(null);
  let preparing: AbortController | undefined;
  let ready = new Map<string, {sha256: string; contentVersion: string; source: MaterialRagSource}>();

  function activeMode() {
    const mode = modes.getActiveMode();
    return mode?.id === modeId && mode.templateType === template ? mode : undefined;
  }

  function fingerprints(grant: RealtimeReplyGrant): Map<string, string> {
    return new Map(grant.publish.map(({id, sha256}) => [id, sha256]));
  }

  function valid(sources: Iterable<Source> = []) {
    try {
      const mode = activeMode();
      if (!mode) return false;
      const refs = [...sources].filter(source => source.kind === 'reference_files');
      if (!refs.length) return true;
      const grant = activeGrant();
      if (!grant || !canRead()) return false;
      const permissions = fingerprints(grant);
      const checked = new Map<string, string>();
      for (const ref of refs) {
        const sha256 = permissions.get(ref.id);
        // A change to another file may advance the grant revision without changing this file.
        if (!sha256 || ref.fingerprint !== sha256 || typeof ref.contentVersion !== 'string' ||
            !Number.isSafeInteger(ref.revision) || ref.revision < 1 || ref.revision > grant.revision) return false;
        const previous = checked.get(ref.id);
        if (previous !== undefined && previous !== ref.contentVersion) return false;
        checked.set(ref.id, ref.contentVersion);
      }
      const versions = modes.getContextReferenceFileVersions(mode, [...checked.keys()]);
      return versions.length === checked.size && versions.every(row =>
        typeof row.contentVersion === 'string' && row.contentVersion === checked.get(row.id));
    } catch { return false; }
  }

  async function prepareMaterials(): Promise<void> {
    preparing?.abort();
    const task = preparing = new AbortController();
    // Leave startup and mode-switch callbacks before reading or indexing documents.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (task.signal.aborted) return;
    try {
      const grant = activeGrant();
      const mode = grant && canRead() ? activeMode() : undefined;
      if (!grant?.publish.length || !mode) {
        ready.clear();
        return;
      }
      const permissions = fingerprints(grant);
      const sources: typeof ready = new Map();
      for (const file of modes.getContextReferenceFiles(mode, [...permissions.keys()])) {
        const {contentVersion} = file;
        const sha256 = permissions.get(file.id);
        if (file.modeId !== modeId || !sha256 || typeof contentVersion !== 'string') continue;
        const cached = ready.get(file.id);
        if (cached?.sha256 === sha256 && cached.contentVersion === contentVersion) {
          sources.set(file.id, cached);
          continue;
        }
        // Bind the authorized content hash to this exact SQLite row version.
        if (createHash('sha256').update(file.content).digest('hex') !== sha256) continue;
        const chunks = chunkReferenceText(file.content);
        await retriever.prepareLexicalChunks(chunks, task.signal);
        if (task.signal.aborted) return;
        sources.set(file.id, {sha256, contentVersion, source: {
          id: file.id, title: file.fileName, text: file.content, chunks, modeId, scope: 'mode',
        }});
      }
      ready = sources;
    } catch {
      if (!task.signal.aborted) ready.clear();
    }
  }

  return {
    modeId: template,
    valid,
    prepareMaterials,
    watch(invalidate: (recheck?: true) => void, switchMode = () => invalidate()) {
      const off = modes.onContextChanged?.(id => {
        if (id && id !== modeId) return;
        const active = modes.getActiveMode();
        if ((active?.id ?? '') !== modeId || (active?.templateType ?? 'general') !== template) {
          switchMode();
          return;
        }
        if (!active) return;
        invalidate(true);
        void prepareMaterials();
      });
      void prepareMaterials();
      return () => {
        preparing?.abort();
        ready.clear();
        off?.();
      };
    },
    materials: async (query: string, signal: AbortSignal): Promise<Source[]> => {
      if (!ready.size || signal.aborted || !canRead()) return [];
      const grant = activeGrant();
      if (!grant || !activeMode()) return [];
      const permissions = fingerprints(grant);
      const snapshot = ready;
      const sources = [...snapshot.values()].flatMap(({sha256, source}) =>
        permissions.get(source.id) === sha256 ? [source] : []);
      if (!sources.length) return [];
      // No embedding pipeline: lexical retrieval cannot fall back to cloud embeddings.
      const {chunks} = await retriever.retrieve({
        query, sources, signal, filters:{modeId,scopes:['mode']}, format:'none', tokenBudget:2000,
      });
      if (!chunks.length || signal.aborted || !canRead()) return [];
      const currentGrant = activeGrant();
      const mode = currentGrant && activeMode();
      if (!currentGrant || !mode) return [];
      const currentPermissions = fingerprints(currentGrant);
      // The retrieval snapshot only selects chunks. The actual send validates
      // their contents against the current grant and the stored file.
      return chunks.flatMap(({sourceId, chunkIndex, text}) => {
        const cached = snapshot.get(sourceId);
        return cached && currentPermissions.get(sourceId) === cached.sha256
          ? [{kind:'reference_files',id:sourceId,revision:currentGrant.revision,chunkIndex,text,
              fingerprint:cached.sha256,contentVersion:cached.contentVersion}]
          : [];
      });
    },
  };
}
