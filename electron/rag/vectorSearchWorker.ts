// electron/rag/vectorSearchWorker.ts
// Worker thread for offloading ALL vector search computation from the Electron main thread.
//
// Handles TWO search strategies:
//   1. nativeVecSearch / nativeSummarySearch: opens its own read-only DB connection
//      and ranks eligible rows in SQLite without transferring BLOBs through the main thread.
//   2. searchChunks / searchSummaries: pure-JS cosine similarity on pre-fetched Float32 blobs.
//
// All responses are sent back as { type: 'result' | 'error', requestId, data? }.

import { parentPort } from 'worker_threads';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import path from 'path';

interface NativeVecSearchChunksMessage {
    type: 'nativeVecSearch';
    requestId: number;
    dbPath: string;
    extPath: string; // path to sqlite-vec extension (without platform suffix)
    queryBlob: Buffer;
    dim: number;        // embedding dimension — selects vec_chunks_{dim} table
    meetingId?: string;
    spaceKey?: string;  // active embedding space — filters m.embedding_space (NOT provider name)
    limit: number;
    minSimilarity: number;
}

interface NativeVecSearchSummariesMessage {
    type: 'nativeVecSearchSummaries';
    requestId: number;
    dbPath: string;
    extPath: string;
    queryBlob: Buffer;
    dim: number;        // embedding dimension — selects vec_summaries_{dim} table
    spaceKey?: string;  // active embedding space — filters m.embedding_space (NOT provider name)
    limit: number;
}

interface SearchChunksMessage {
    type: 'searchChunks';
    requestId: number;
    queryEmbedding: Float32Array;  // Transferred, not copied
    rowCount: number;
    embeddingDim: number;
    embeddings: Float32Array;      // Flat buffer: N rows × D dims, transferred
    rowMeta: Array<{               // Lightweight metadata (no embedding copy)
        id: number;
        meeting_id: string;
        chunk_index: number;
        speaker: string;
        start_timestamp_ms: number;
        end_timestamp_ms: number;
        cleaned_text: string;
        token_count: number;
        meeting_start_time_ms?: number | null;
        meeting_created_at?: string | number | null;
    }>;
    minSimilarity: number;
    limit: number;
}

interface SearchSummariesMessage {
    type: 'searchSummaries';
    requestId: number;
    queryEmbedding: Float32Array;
    rowCount: number;
    embeddingDim: number;
    embeddings: Float32Array;
    rowMeta: Array<{
        id: number;
        meeting_id: string;
        summary_text: string;
    }>;
    limit: number;
}

type WorkerMessage = NativeVecSearchChunksMessage | NativeVecSearchSummariesMessage | SearchChunksMessage | SearchSummariesMessage;

// ============================================
// Math helpers — operates directly on Float32Array slices
// ============================================

function cosineSimilarityF32(
    a: Float32Array,
    b: Float32Array,
    bOffset: number,
    dim: number
): number {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < dim; i++) {
        const ai = a[i];
        const bi = b[bOffset + i];
        dotProduct += ai * bi;
        normA += ai * ai;
        normB += bi * bi;
    }

    const magnitude = Math.sqrt(normA) * Math.sqrt(normB);
    return magnitude === 0 ? 0 : dotProduct / magnitude;
}

function parseDateLike(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function computeAbsoluteStart(
    meetingStartTimeMs: unknown,
    meetingCreatedAt: unknown,
    chunkStartMs: unknown,
): number | null {
    const base = typeof meetingStartTimeMs === 'number' && Number.isFinite(meetingStartTimeMs)
        ? meetingStartTimeMs
        : parseDateLike(meetingCreatedAt);
    const offset = typeof chunkStartMs === 'number' && Number.isFinite(chunkStartMs) ? chunkStartMs : 0;
    return typeof base === 'number' ? base + offset : null;
}

// ============================================
// Message handler
// ============================================

if (!parentPort) {
    throw new Error('vectorSearchWorker must be run as a worker_threads Worker');
}

// Cache for DB connections keyed by DB path to avoid re-opening on every call.
// The worker is long-lived, so this is safe and efficient.
const dbCache = new Map<string, Database.Database>();

function getDb(dbPath: string, extPath: string): Database.Database {
    if (dbCache.has(dbPath)) return dbCache.get(dbPath)!;
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
        db.loadExtension(extPath);
    } catch (e) {
        // Extension may already be loaded or unavailable; proceed anyway.
    }
    db.function('query_cosine', { directOnly: true }, (query: Buffer, vector: Buffer) => {
        const dim = query.byteLength / 4;
        return cosineSimilarityF32(
            new Float32Array(query.buffer, query.byteOffset, dim),
            new Float32Array(vector.buffer, vector.byteOffset, dim), 0, dim,
        );
    });
    dbCache.set(dbPath, db);
    return db;
}

// sqlite-vec can tie or reverse close matches. Keep the whole cutoff band and
// use the JS fallback's scorer before LIMIT. Extreme norms skip native scoring.
function scopedNeighbors(db: Database.Database, message: NativeVecSearchChunksMessage | NativeVecSearchSummariesMessage) {
    const { dim, spaceKey, queryBlob, limit } = message;
    const chunks = message.type === 'nativeVecSearch';
    const table = chunks ? 'chunks' : 'chunk_summaries';
    const meetingId = chunks ? message.meetingId : undefined;
    const source = `FROM ${table} r JOIN meetings m ON m.id = r.meeting_id`;
    const scope = `WHERE m.embedding_space = @spaceKey AND length(r.embedding) = @bytes
                   ${meetingId ? 'AND r.meeting_id = @meetingId' : ''}`;
    const params = { spaceKey, bytes: dim * 4, meetingId, limit };
    const columns = 'r.*, m.start_time AS meeting_start_time_ms, m.created_at AS meeting_created_at';
    const query = new Float32Array(queryBlob.buffer, queryBlob.byteOffset, dim);
    const norm = Math.sqrt(query.reduce((sum, x) => sum + x * x, 0));
    if (norm === 0) {
        return db.prepare(`SELECT ${columns}, 0 AS similarity ${source} ${scope} ORDER BY r.id LIMIT @limit`)
            .all(params) as any[];
    }

    // Split off one byte-identical group. Top K from each disjoint set
    // suffices for the global top K, regardless of the number of exceptions.
    return db.transaction(() => {
        const sample = db.prepare(`SELECT r.embedding ${source} ${scope} LIMIT 3`)
            .pluck().all(params) as Buffer[];
        if (!sample.length) return [];
        const shared = sample.find((value, i) => sample.some((other, j) => j < i && value.equals(other)));

        const score = (embedding: Buffer) =>
            cosineSimilarityF32(query, new Float32Array(embedding.buffer, embedding.byteOffset, dim), 0, dim);

        // A repeated sample may be the minority. If all other rows are
        // identical, score that group once too. Otherwise retain native ranking.
        const alternatives = shared ? db.prepare(`SELECT DISTINCT r.embedding
            ${source} ${scope} AND r.embedding <> @shared LIMIT 2`)
            .pluck().all({ ...params, shared }) as Buffer[] : [];
        if (shared && alternatives.length < 2) {
            const groups = [shared, ...alternatives]
                .map(embedding => ({ embedding, similarity: score(embedding) }))
                .sort((a, b) => b.similarity - a.similarity);
            if (groups.length === 1 || groups[0].similarity === groups[1].similarity) {
                return db.prepare(`SELECT ${columns}, @similarity AS similarity ${source} ${scope} ORDER BY r.id LIMIT @limit`)
                    .all({ ...params, similarity: groups[0].similarity }) as any[];
            }
            const best = db.prepare(`SELECT ${columns}, @similarity AS similarity
                ${source} ${scope} AND r.embedding = @embedding ORDER BY r.id LIMIT @limit`);
            const rows = best.all({ ...params, ...groups[0] }) as any[];
            if (rows.length < limit) rows.push(...best.all({ ...params, ...groups[1], limit: limit - rows.length }));
            return rows;
        }

        // The squared norms must be normal finite float32 values. For both
        // candidates allow four accumulated rounding errors per dimension.
        const roundingBand = 2 * 4 * dim * 2 ** -24;
        const others = db.prepare(`
            WITH distances AS MATERIALIZED (
                SELECT r.id, CASE
                    WHEN @norm BETWEEN @minNorm AND @maxNorm
                     AND vec_distance_l2(r.embedding, zeroblob(@bytes)) BETWEEN @minNorm AND @maxNorm
                    THEN vec_distance_cosine(r.embedding, @query)
                    ELSE 1 - query_cosine(@query, r.embedding)
                END AS distance
                ${source} ${scope} ${shared ? 'AND r.embedding <> @shared' : ''}
            )
            SELECT ${columns}, query_cosine(@query, r.embedding) AS similarity ${source}
            WHERE r.id IN (
                SELECT id FROM distances WHERE distance <= COALESCE(
                    (SELECT distance FROM distances ORDER BY distance LIMIT 1 OFFSET @limit - 1), 2
                ) + @roundingBand
            )
            ORDER BY similarity DESC, r.id LIMIT @limit
        `).all({ ...params, shared, query: queryBlob, norm, minNorm: 2 ** -63, maxNorm: 2 ** 63, roundingBand }) as any[];
        if (!shared) return others;

        const similarity = score(shared);
        const winners = db.prepare(`SELECT ${columns}, @similarity AS similarity
            ${source} ${scope} AND r.embedding = @shared ORDER BY r.id LIMIT @limit`)
            .all({ ...params, shared, similarity }) as any[];
        return winners.concat(others).sort((a, b) => b.similarity - a.similarity || a.id - b.id).slice(0, limit);
    })();
}

parentPort.on('message', (message: WorkerMessage) => {
    try {
        switch (message.type) {
            case 'searchChunks': {
                const { requestId, queryEmbedding, embeddings, embeddingDim, rowMeta, minSimilarity, limit } = message;
                const scored: Array<{
                    id: number;
                    meetingId: string;
                    chunkIndex: number;
                    speaker: string;
                    startMs: number;
                    endMs: number;
                    text: string;
                    tokenCount: number;
                    meetingStartTimeMs?: number | null;
                    meetingCreatedAtMs?: number | null;
                    absoluteStartMs?: number | null;
                    similarity: number;
                }> = [];

                for (let i = 0; i < rowMeta.length; i++) {
                    const similarity = cosineSimilarityF32(queryEmbedding, embeddings, i * embeddingDim, embeddingDim);
                    if (similarity >= minSimilarity) {
                        const meta = rowMeta[i];
                        scored.push({
                            id: meta.id,
                            meetingId: meta.meeting_id,
                            chunkIndex: meta.chunk_index,
                            speaker: meta.speaker,
                            startMs: meta.start_timestamp_ms,
                            endMs: meta.end_timestamp_ms,
                            text: meta.cleaned_text,
                            tokenCount: meta.token_count,
                            meetingStartTimeMs: typeof meta.meeting_start_time_ms === 'number' ? meta.meeting_start_time_ms : null,
                            meetingCreatedAtMs: parseDateLike(meta.meeting_created_at),
                            absoluteStartMs: computeAbsoluteStart(meta.meeting_start_time_ms, meta.meeting_created_at, meta.start_timestamp_ms),
                            similarity
                        });
                    }
                }

                scored.sort((a, b) => b.similarity - a.similarity || a.id - b.id);
                parentPort!.postMessage({
                    type: 'result',
                    requestId,
                    data: scored.slice(0, limit)
                });
                break;
            }

            case 'searchSummaries': {
                const { requestId, queryEmbedding, embeddings, embeddingDim, rowMeta, limit } = message;
                const scored: Array<{
                    id: number;
                    meetingId: string;
                    summaryText: string;
                    similarity: number;
                }> = [];

                for (let i = 0; i < rowMeta.length; i++) {
                    const similarity = cosineSimilarityF32(queryEmbedding, embeddings, i * embeddingDim, embeddingDim);
                    const meta = rowMeta[i];
                    scored.push({
                        id: meta.id,
                        meetingId: meta.meeting_id,
                        summaryText: meta.summary_text,
                        similarity
                    });
                }

                scored.sort((a, b) => b.similarity - a.similarity || a.id - b.id);
                parentPort!.postMessage({
                    type: 'result',
                    requestId,
                    data: scored.slice(0, limit).map(({ id, ...summary }) => summary)
                });
                break;
            }

            case 'nativeVecSearch': {
                const { requestId, dbPath, extPath, dim, minSimilarity } = message;
                // P1-4: validate dim before interpreting the query and stored BLOBs.
                // This worker runs in a separate thread and receives messages from the main process,
                // so it operates at a trust boundary — the value must be validated here independently.
                if (!Number.isInteger(dim) || dim <= 0 || dim > 65536) {
                    parentPort!.postMessage({ type: 'error', requestId, error: `Invalid embedding dimension: ${dim}` });
                    break;
                }
                const db = getDb(dbPath, extPath);
                const scored: any[] = [];
                for (const c of scopedNeighbors(db, message)) {
                    const similarity = c.similarity;
                    if (similarity >= minSimilarity) {
                        scored.push({ id: c.id, meetingId: c.meeting_id, chunkIndex: c.chunk_index,
                            speaker: c.speaker, startMs: c.start_timestamp_ms, endMs: c.end_timestamp_ms,
                            text: c.cleaned_text, tokenCount: c.token_count,
                            meetingStartTimeMs: typeof c.meeting_start_time_ms === 'number' ? c.meeting_start_time_ms : null,
                            meetingCreatedAtMs: parseDateLike(c.meeting_created_at),
                            absoluteStartMs: computeAbsoluteStart(c.meeting_start_time_ms, c.meeting_created_at, c.start_timestamp_ms),
                            similarity });
                    }
                }
                parentPort!.postMessage({ type: 'result', requestId, data: scored });
                break;
            }

            case 'nativeVecSearchSummaries': {
                const { requestId, dbPath, extPath, dim } = message;
                // P1-4: same integer validation as nativeVecSearch — worker trust boundary.
                if (!Number.isInteger(dim) || dim <= 0 || dim > 65536) {
                    parentPort!.postMessage({ type: 'error', requestId, error: `Invalid embedding dimension: ${dim}` });
                    break;
                }
                const db = getDb(dbPath, extPath);
                const results = scopedNeighbors(db, message).map(row => ({
                    meetingId: row.meeting_id, summaryText: row.summary_text, similarity: row.similarity
                }));
                parentPort!.postMessage({ type: 'result', requestId, data: results });
                break;
            }

            default:

                parentPort!.postMessage({
                    type: 'error',
                    requestId: (message as any).requestId,
                    error: `Unknown message type: ${(message as any).type}`
                });
        }
    } catch (error: any) {
        parentPort!.postMessage({
            type: 'error',
            requestId: (message as any).requestId,
            error: error.message
        });
    }
});
