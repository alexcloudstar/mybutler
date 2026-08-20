import Database from 'better-sqlite3';

import { CoreMemory } from './core-memory';
import { encode } from '../db/embedding-codec';
import { embed } from '../llm/ollama';
import { scoreFact } from './scoring';
import { Fact, RetrievedFact } from '../shared/types';

const RRF_K = 60;
const MIN_CONFIDENCE = 0.3;

type VecMatch = { fact_id: number; distance: number };

function sanitizeForFTS(query: string): string {
    const tokens = query.split(/[^a-zA-Z0-9]+/).filter(Boolean);
    if (tokens.length === 0) return '';
    return tokens.map((t) => `"${t}"`).join(' OR ');
}

function keywordSearch(db: Database.Database, query: string, limit: number): Fact[] {
    const ftsQuery = sanitizeForFTS(query);
    if (!ftsQuery) return [];
    return db.prepare<[string, number], Fact>(`
        SELECT facts.* FROM facts
        JOIN facts_fts ON facts.id = facts_fts.rowid
        WHERE facts_fts MATCH ?
        ORDER BY bm25(facts_fts)
        LIMIT ?
    `).all(ftsQuery, limit);
}

/**
 * Exact KNN via sqlite-vec's vec0 table: compiled, SIMD-accelerated
 * distance computation inside SQLite, instead of decoding every embedding
 * BLOB into a JS array and looping in interpreted code. Still O(n) (vec0
 * is brute-force, not an ANN index; see docs/architecture.md for why
 * that's the right tradeoff here), just a much faster constant factor.
 */
function vectorSearch(db: Database.Database, queryEmbedding: number[], limit: number): Fact[] {
    const encoded = encode(queryEmbedding);
    const matches = db.prepare<[Buffer, number], VecMatch>(`
        SELECT fact_id, distance FROM vec_facts WHERE embedding MATCH ? AND k = ? ORDER BY distance
    `).all(encoded, limit);
    if (matches.length === 0) return [];

    const ids = matches.map((m) => m.fact_id);
    const placeholders = ids.map(() => '?').join(',');
    const facts = db.prepare<number[], Fact>(`SELECT * FROM facts WHERE id IN (${placeholders})`).all(...ids);
    const byId = new Map<number, Fact>(facts.map((f) => [f.id, f]));
    return ids.map((id) => byId.get(id)).filter((f): f is Fact => Boolean(f));
}

function recordAccess(db: Database.Database, coreMemory: CoreMemory | null, factId: number): void {
    const now = new Date().toISOString();
    if (coreMemory) {
        const updated = db.prepare<[string, number], Fact>(`
            UPDATE facts SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ? RETURNING *
        `).get(now, factId);
        if (updated) coreMemory.upsert(updated);
    } else {
        db.prepare(`UPDATE facts SET access_count = access_count + 1, last_accessed_at = ? WHERE id = ?`).run(now, factId);
    }
}

/**
 * Hybrid retrieval: FTS5 keyword search + exact vector KNN, merged by
 * reciprocal rank fusion, then re-weighted by the self-weighting memory
 * score (recency decay x frequency reinforcement, see scoring.js) so
 * facts that keep proving useful outrank equally-relevant but stale or
 * never-confirmed ones. Facts that make the final cut have their access
 * tracked, which is what makes the weighting self-updating over time.
 */
export async function search(db: Database.Database, coreMemory: CoreMemory | null, query: string, limit: number = 8): Promise<RetrievedFact[]> {
    const keywordRanked = keywordSearch(db, query, 20);
    const queryEmbedding = await embed(query);
    const vectorRanked = vectorSearch(db, queryEmbedding, 20);

    const rrfScores = new Map<number, number>();
    const factsById = new Map<number, Fact>();

    const accumulate = (ranked: Fact[]): void => {
        ranked.forEach((fact, rank) => {
            rrfScores.set(fact.id, (rrfScores.get(fact.id) || 0) + 1 / (RRF_K + rank + 1));
            factsById.set(fact.id, fact);
        });
    };
    accumulate(keywordRanked);
    accumulate(vectorRanked);

    const now = Date.now();
    const results = [...rrfScores.entries()]
        .filter(([id]) => ((factsById.get(id) as Fact).confidence || 0) >= MIN_CONFIDENCE)
        .map(([id, rrfScore]) => {
            const fact = factsById.get(id) as Fact;
            return { fact, score: rrfScore * scoreFact(fact, now) };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);

    for (const { fact } of results) {
        recordAccess(db, coreMemory, fact.id);
    }

    return results;
}

/**
 * Renders retrieved facts into a compact, dense block instead of handing
 * the LLM raw table rows (ids, embeddings, RRF scores).
 */
export function compress(retrieved: RetrievedFact[]): string {
    if (retrieved.length === 0) return '(no relevant facts found in memory)';
    return retrieved
        .map(({ fact }) => `- ${fact.entity}: ${fact.claim} [confidence ${Math.round(fact.confidence * 100)}%, recorded ${fact.created_at}]`)
        .join('\n');
}
