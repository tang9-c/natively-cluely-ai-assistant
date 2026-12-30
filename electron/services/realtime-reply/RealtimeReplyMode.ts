import type { ModesManager } from '../ModesManager';
import { MaterialRagRetriever, type MaterialRagSource } from '../knowledge/MaterialRagRetriever';
import { chunkReferenceText } from '../knowledge/ReferenceTextChunker';
import type { Source } from './RealtimeReplyPolicy';

export function replyMode(modeId: string, template: string, modes: ModesManager, canRead: () => boolean) {
  const retriever = new MaterialRagRetriever(null);
  let preparing: AbortController | undefined;
  let ready = new Map<string, {version: string; source: MaterialRagSource}>();

  function activeMode() {
    const mode = modes.getActiveMode();
    return mode?.id === modeId && mode.templateType === template ? mode : undefined;
  }

  function valid(sources: Iterable<Source> = [], context?: string) {
    try {
      const mode = activeMode();
      if (!mode) return false;
      if (context !== undefined && (!canRead() || mode.customContext?.trim() !== context)) return false;
      const expected = new Map<string, string>();
      for (const source of sources) {
        if (source.kind !== 'reference_files') continue;
        if (typeof source.revision !== 'string' ||
            (expected.has(source.id) && expected.get(source.id) !== source.revision)) return false;
        expected.set(source.id, source.revision);
      }
      if (!expected.size) return true;
      if (!canRead()) return false;
      const current = modes.getContextReferenceFileVersions(mode, [...expected.keys()]);
      return current.length === expected.size && current.every(file =>
        typeof file.contentVersion === 'string' && expected.get(file.id) === file.contentVersion);
    } catch { return false; }
  }

  async function prepareMaterials(): Promise<void> {
    preparing?.abort();
    const task = preparing = new AbortController();
    // Leave startup and mode-switch callbacks before reading or indexing documents.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (task.signal.aborted) return;
    try {
      const mode = canRead() ? activeMode() : undefined;
      if (!mode) {
        ready.clear();
        return;
      }
      const sources: typeof ready = new Map();
      const pending = new Map<string, string>();
      for (const {id, contentVersion} of modes.getContextReferenceFileVersions(mode)) {
        const cached = ready.get(id);
        if (cached && cached.version === contentVersion) sources.set(id, cached);
        else pending.set(id, contentVersion);
      }
      if (pending.size) {
        for (const file of modes.getContextReferenceFiles(mode, [...pending.keys()])) {
          const {contentVersion} = file;
          if (file.modeId !== modeId || typeof contentVersion !== 'string' ||
              contentVersion !== pending.get(file.id)) continue;
          const chunks = chunkReferenceText(file.content);
          await retriever.prepareLexicalChunks(chunks, task.signal);
          if (task.signal.aborted) return;
          sources.set(file.id, {version: contentVersion, source: {
            id: file.id, title: file.fileName, text: file.content, chunks, modeId, scope: 'mode',
          }});
        }
      }
      ready = sources;
    } catch {
      if (!task.signal.aborted) ready.clear();
    }
  }

  return {
    modeId: template,
    modeContext: () => canRead() ? activeMode()?.customContext?.trim() || undefined : undefined,
    valid,
    prepareMaterials,
    watch(invalidate: (recheck?: true) => void, switchMode = () => invalidate()) {
      const off = modes.onContextChanged(id => {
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
        off();
      };
    },
    materials: async (query: string, signal: AbortSignal): Promise<Source[]> => {
      if (!ready.size || signal.aborted || !canRead() || !activeMode()) return [];
      const snapshot = ready;
      // No embedding pipeline: lexical retrieval cannot fall back to cloud embeddings.
      const {chunks} = await retriever.retrieve({
        query, sources: [...snapshot.values()].map(entry => entry.source),
        signal, filters:{modeId,scopes:['mode']}, format:'none', tokenBudget:2000,
      });
      if (!chunks.length || signal.aborted || !canRead()) return [];
      const mode = activeMode();
      if (!mode) return [];
      const ids = [...new Set(chunks.map(chunk => chunk.sourceId))];
      const latest = new Map(modes.getContextReferenceFileVersions(mode, ids)
        .map(file => [file.id, file.contentVersion]));
      return chunks.flatMap(({sourceId, chunkIndex, text}) => {
        const cached = snapshot.get(sourceId);
        return cached && cached.version === latest.get(sourceId)
          ? [{kind:'reference_files', id:sourceId, revision:cached.version, chunkIndex, text}]
          : [];
      });
    },
  };
}
