import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import type { EmbeddingModelCandidate } from './providers/LocalEmbeddingModelValidator';

type Job = { resolve: (vectors: number[][]) => void; reject: (err: Error) => void; timer: NodeJS.Timeout };
type Slot = {
  loaded?: boolean; owners: number; jobs: Map<number, Job>; child?: ChildProcess; ready?: Promise<void>;
  idle?: NodeJS.Timeout; retryAt: number;
};

// The main bundle is emitted one level above the RAG worker.
export function localWorkerPath(dir: string) {
  const folder = path.basename(dir) === 'rag' ? dir : path.join(dir,'rag');
  return path.join(folder, 'localEmbeddingWorker.js');
}

export class LocalEmbeddingRuntime {
  private slots = new Map<string, Slot>();
  private serial = 0;
  constructor(private spawn = () => fork(localWorkerPath(__dirname), [], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore','ignore','ignore','ipc'],
  }), private idleMs = 180000) {}

  acquire(space: string, candidates: EmbeddingModelCandidate[]) {
    const slot: Slot = this.slots.get(space) ?? {owners: 0, jobs: new Map(), retryAt: 0};
    this.slots.set(space, slot);
    slot.owners++;
    let released = false;
    const close = () => {
      clearTimeout(slot.idle);
      const child = slot.child;
      slot.loaded = false;
      slot.child = slot.ready = undefined;
      child?.kill();
      if (!slot.owners) this.slots.delete(space);
    };
    const idle = () => {
      if (slot.jobs.size) return;
      clearTimeout(slot.idle);
      if (!slot.owners) close();
      else slot.idle = setTimeout(close, this.idleMs);
    };
    const fail = () => {
      slot.retryAt = Date.now() + 30000;
      for (const job of slot.jobs.values()) {
        clearTimeout(job.timer);
        job.reject(new Error('Local embedding unavailable'));
      }
      slot.jobs.clear();
      close();
    };
    const failJob = (id: number, timedOut = false) => {
      const job = slot.jobs.get(id);
      if (!job) return;
      if (!slot.loaded) return fail(); // Shared warmup failed.
      clearTimeout(job.timer);
      slot.jobs.delete(id);
      job.reject(new Error('Local embedding unavailable'));
      // Don't tear down an unrelated in-flight job. Retire a stalled worker
      // once no other request is waiting for it.
      if (timedOut && !slot.jobs.size) close();
      else idle();
    };
    const run = (texts: string[]) => new Promise<number[][]>((resolve, reject) => {
      clearTimeout(slot.idle);
      const id = ++this.serial;
      slot.jobs.set(id, {resolve, reject, timer: setTimeout(() => failJob(id, true), 30000)});
      try {
        if (!slot.child) {
          const child = slot.child = this.spawn();
          const lost = () => { if (slot.child === child) fail(); };
          child.on('error', lost).on('exit', lost);
          child.on('message', ({id, vectors}: {id: number; vectors?: number[][]}) => {
            const job = slot.jobs.get(id);
            if (!job || slot.child !== child) return;
            if (!vectors) return failJob(id);
            clearTimeout(job.timer);
            slot.jobs.delete(id);
            job.resolve(vectors);
            idle();
          });
        }
        slot.child.send({id, texts, candidates});
      } catch { fail(); }
    });
    const warm = () => {
      if (released || Date.now() < slot.retryAt) return Promise.reject(new Error('Local embedding offline'));
      if (!slot.ready) {
        const promise = run([]).then(() => { if (slot.child) slot.loaded = true; });
        if (slot.child) slot.ready = promise;
        return promise;
      }
      if (slot.loaded) idle();
      return slot.ready;
    };
    return {
      warm,
      isReady: () => !released && !!slot.loaded,
      embedBatch: async (texts: string[]) => {
        if (!slot.loaded) await warm();
        if (released || !slot.child) throw new Error('Local embedding stopped');
        return run(texts);
      },
      release: () => {
        if (released) return;
        released = true;
        slot.owners--;
        // Only the last consumer may interrupt an in-flight load or batch.
        if (!slot.owners && slot.jobs.size) fail();
        else idle();
      },
    };
  }
}

export const localEmbeddingRuntime = new LocalEmbeddingRuntime();
