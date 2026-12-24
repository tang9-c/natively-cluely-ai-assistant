import { LocalEmbeddingProvider } from './providers/LocalEmbeddingProvider';
import type { EmbeddingModelCandidate } from './providers/LocalEmbeddingModelValidator';

let provider: LocalEmbeddingProvider;
let queue = Promise.resolve();
process.on('message', ({id, candidates, texts}: {id: number; candidates: EmbeddingModelCandidate[]; texts: string[]}) => {
  queue = queue.then(async () => {
    provider ??= new LocalEmbeddingProvider(candidates);
    if (!texts.length && !await provider.isAvailable()) throw new Error('Unavailable');
    process.send?.({id, vectors: await provider.embedBatch(texts)});
  }).catch(() => { process.send?.({id}); });
});
process.once('disconnect', () => process.exit());
