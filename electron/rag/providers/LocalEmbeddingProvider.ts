// @huggingface/transformers is ESM-only — must use dynamic import()
import { localEmbeddingRuntime } from '../LocalEmbeddingRuntime';
import path from 'path';
import { IEmbeddingProvider } from './IEmbeddingProvider';
import {
  EmbeddingModelCandidate,
  loadFirstValidatedEmbeddingModel,
} from './LocalEmbeddingModelValidator';
import { embeddingSpaceKey } from '../embeddingSpace';
import { telemetryService } from '../../services/telemetry/TelemetryService';

const LOCAL_EMBED_BATCH_SIZE = 1;

export class LocalEmbeddingProvider implements IEmbeddingProvider {
  readonly name = 'local';
  readonly dimensions = 384; // paraphrase-multilingual-MiniLM-L12-v2
  readonly model = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
  readonly space: string;

  private pipe: any = null;
  private loadingPromise: Promise<void> | null = null; // prevents concurrent init races
  private modelPath: string | null = null;
  // Mirrors the IntentClassifierWorker pattern: once Transformers.js WASM
  // init has failed (missing binding, proxy blocked, etc.), don't keep
  // retrying on every embed() call — surface the failure so callers can
  // switch to a cloud provider instead of paying the multi-second WASM
  // boot cost on every RAG retrieval.
  private loadFailed = false;

  private lease?: ReturnType<typeof localEmbeddingRuntime.acquire>;
  private readonly app?: import('electron').App;

  constructor(private workerCandidates?: EmbeddingModelCandidate[]) {
    this.space = embeddingSpaceKey({ name: this.name, model: this.model, dimensions: this.dimensions });
    // The packaged Node worker has no Electron module. It receives paths from the parent.
    if (workerCandidates) return;
    this.app = require('electron').app;
    if (typeof this.app?.getAppPath === 'function') {
      this.lease = localEmbeddingRuntime.acquire(this.space + ':int8', this.resolveModelCandidates());
    }
  }

  isReady(): boolean {
    return this.lease?.isReady() ?? !!this.pipe;
  }

  release(): void {
    this.lease?.release();
  }

  private resolveModelCandidates(): EmbeddingModelCandidate[] {
    const app = this.app;
    if (!app) return [];
    const downloadedModelsPath =
      typeof app.getPath === 'function'
        ? path.join(app.getPath('userData'), 'models')
        : path.join(app.getAppPath(), 'resources', 'models');
    const bundledModelsPath = path.join(
      app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources'),
      'models'
    );
    return [
      { source: 'downloaded', rootPath: downloadedModelsPath },
      { source: 'bundled', rootPath: bundledModelsPath },
    ];
  }

  async isAvailable(): Promise<boolean> {
    if (process.env.CUEUP_TEST_LOCAL_EMBEDDING_AVAILABLE === '1') {
      return true;
    }

    // Local model is ALWAYS available after install — this is the guarantee
    try {
      await this.ensureLoaded();
      return true;
    } catch {
      console.error('[LocalEmbeddingProvider] Model failed to load', { code: 'validation_failed' });
      return false;
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.lease) return this.lease.warm();
    if (this.pipe) return;

    // If a previous load attempt already failed, fail fast instead of paying
    // the full WASM boot cost again. EmbeddingPipeline catches this in
    // isAvailable() (returns false) and RAGManager falls through to whatever
    // cloud provider is configured.
    if (this.loadFailed) {
      throw new Error('[LocalEmbeddingProvider] Local embedding load previously failed; cloud provider required');
    }

    // If another caller already kicked off loading, wait for that same promise
    // rather than launching a second concurrent pipeline() call.
    if (this.loadingPromise) {
      await this.loadingPromise;
      return;
    }

    this.loadingPromise = (async () => {
      // Use new Function() to force a true ESM dynamic import at runtime.
      // TypeScript with module:commonjs rewrites `await import(...)` to
      // `Promise.resolve().then(() => require(...))`, which fails for ESM-only
      // packages like @huggingface/transformers. The new Function() trick is opaque
      // to the TypeScript compiler so it is left as a real import() call.
      const { pipeline, env } = await (new Function('return import("@huggingface/transformers")')()) as any;

      // Route ONNX/WASM through a worker thread. Without this, transformers.js
      // loads WASM on the main thread where Electron's main-process origin
      // policy + V8 sandboxing can block the cross-origin WASM fetch on first
      // boot, which previously caused ensureLoaded() to throw on every cold
      // start and propagate as a hard RAG init failure (no cloud fallback).
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.proxy = true;
      }

      const loaded = await loadFirstValidatedEmbeddingModel({
        candidates: this.workerCandidates ?? this.resolveModelCandidates(),
        dimensions: this.dimensions,
        createPipeline: async (rootPath) => {
          env.cacheDir = rootPath;
          env.localModelPath = rootPath;
          env.allowLocalModels = true;
          env.allowRemoteModels = false;
          return pipeline('feature-extraction', this.model, {
            local_files_only: true,
            model_file_name: 'model_int8',
          });
        },
        onValidation: (event) => {
          if (this.workerCandidates) return;
          console.info('[LocalEmbeddingProvider] Model validation', event);
          telemetryService.track({
            name: 'rag_embedding_model_validation',
            status: event.status,
            properties: {
              source: event.source,
              stage: event.stage,
              code: event.code,
              appVersion: this.app?.getVersion?.() ?? 'unknown',
            },
          });
        },
      });
      this.modelPath = loaded.rootPath;
      this.pipe = loaded.pipeline;
    })();

    try {
      await this.loadingPromise;
    } catch (e) {
      // Reset so a future call can retry, but mark the provider as
      // permanently-failed-for-this-process so embed() callers don't pay the
      // WASM boot cost on every RAG retrieval after a failed first init.
      this.loadingPromise = null;
      this.loadFailed = true;
      throw e;
    }
  }

  async embed(text: string): Promise<number[]> {
    await this.ensureLoaded();
    if (this.lease) return (await this.lease.embedBatch([text]))[0];
    const output = await this.pipe(text, { pooling: 'mean', normalize: true });
    return Array.from(output.data as Float32Array);
  }

  readonly symmetric = true;

  async embedQuery(text: string): Promise<number[]> {
    return this.embed(text); // paraphrase-multilingual-MiniLM-L12-v2 is symmetric
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    await this.ensureLoaded();

    if (this.lease) return this.lease.embedBatch(texts);
    const result: number[][] = [];
    for (let start = 0; start < texts.length; start += LOCAL_EMBED_BATCH_SIZE) {
      const batch = texts.slice(start, start + LOCAL_EMBED_BATCH_SIZE);
      const output = await this.pipe(batch, { pooling: 'mean', normalize: true });
      for (let index = 0; index < batch.length; index += 1) {
        const offset = index * this.dimensions;
        result.push(Array.from(output.data.slice(offset, offset + this.dimensions)));
      }
    }
    return result;
  }
}
