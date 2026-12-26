import { LocalEmbeddingProvider } from './providers/LocalEmbeddingProvider';
import type { EmbeddingModelCandidate } from './providers/LocalEmbeddingModelValidator';

let provider: LocalEmbeddingProvider;
let queue = Promise.resolve();
process.on('message', ({id, candidates, texts}: {id: number; candidates: EmbeddingModelCandidate[]; texts: string[]}) => {
  queue = queue.then(async () => {
    // Let the event loop drain native ONNX cleanup when the parent disconnects.
    if (!process.connected) return;
    provider ??= new LocalEmbeddingProvider(candidates);
    if (!texts.length && !await provider.isAvailable()) throw new Error('Unavailable');
    const vectors = await provider.embedBatch(texts);
    if (process.connected) process.send?.({id, vectors});
  }).catch(() => { if (process.connected) process.send?.({id}); });
});
