import Database from 'better-sqlite3';

import { CoreMemory } from './core-memory';
import { encode } from '../db/embedding-codec';
import { logger } from '../shared/logger';
import { generate, embed } from '../llm/ollama';
import { scoreFact } from './scoring';
import { Fact } from '../shared/types';

// ~33MB of facts+embeddings at this size; see docs/architecture.md.
export const DEFAULT_MAX_FACTS = 10000;

type ExtractedFact = { entity: string; claim: string; confidence: number };

function extractedFactsSchema(): object {
    return {
        type: 'array',
        items: {
            type: 'object',
            properties: {
                entity: { type: 'string' },
                claim: { type: 'string' },
                confidence: { type: 'number' }
            },
            required: ['entity', 'claim', 'confidence']
        }
    };
}

function extractionPrompt(userMessage: string): string {
    return `The user just said the following to a private local assistant. Extract any facts they explicitly stated that are worth remembering for later (their own preferences, history, ongoing projects, or external facts they shared about themselves or people/things they mentioned).

Rules:
- Only extract facts EXPLICITLY stated by the user in this message. Never infer, guess, or use outside knowledge.
- Do NOT extract general knowledge, trivia, or facts that don't relate to the user's own context, even if the message mentions them.
- Each fact needs an entity (who or what it's about, often "the user" but can be a person/project/thing they mentioned), a short self-contained claim, and a confidence from 0.0 to 1.0 (1.0 only for clear, unambiguous statements).
- If there is nothing fact-worthy here (a greeting, a general-knowledge question, small talk, a question with no new information in it), respond with exactly: []
- Respond with ONLY a JSON array, no prose, no markdown fences.

User's message: "${userMessage}"`;
}

/**
 * Same defensive fallback as the old capture-based extractor: try the
 * plain array first, then an object wrapping an array, then a single
 * bare fact object. Cheap insurance against the model deviating from
 * the JSON Schema.
 */
function parseFacts(raw: string): ExtractedFact[] {
    const trimmed = raw.trim();
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch (err) {
        throw new Error(`Model response was not valid JSON: ${trimmed.slice(0, 200)}`);
    }

    if (Array.isArray(parsed)) return parsed as ExtractedFact[];
    if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (Object.keys(obj).length === 0) return [];
        const arrayValue = Object.values(obj).find((v) => Array.isArray(v));
        if (arrayValue) return arrayValue as ExtractedFact[];
        if ('entity' in obj && 'claim' in obj && 'confidence' in obj) return [obj as unknown as ExtractedFact];
    }
    throw new Error(`Model response had no array field or fact shape: ${trimmed.slice(0, 200)}`);
}

function isValidExtractedFact(fact: ExtractedFact): boolean {
    return Boolean(fact.entity) && Boolean(fact.claim) && typeof fact.confidence === 'number' && !Number.isNaN(fact.confidence);
}

function pruneToCapacity(db: Database.Database, coreMemory: CoreMemory | null, maxFacts: number): number {
    const count = db.prepare<[], { c: number }>(`SELECT COUNT(*) AS c FROM facts`).get()!.c;
    const over = count - maxFacts;
    if (over <= 0) return 0;

    const all = db.prepare<[], Fact>(`SELECT * FROM facts`).all();
    const now = Date.now();
    all.sort((a, b) => scoreFact(a, now) - scoreFact(b, now));
    const toEvict = all.slice(0, over);

    const deleteFact = db.prepare<[number]>(`DELETE FROM facts WHERE id = ?`);
    const deleteVector = db.prepare<[bigint]>(`DELETE FROM vec_facts WHERE fact_id = ?`);
    db.transaction(() => {
        for (const fact of toEvict) {
            deleteFact.run(fact.id);
            deleteVector.run(BigInt(fact.id));
            if (coreMemory) coreMemory.remove(fact.id);
        }
    })();

    return toEvict.length;
}

/**
 * Distills a single chat message into facts and stores them. Meant to be
 * called fire-and-forget, after the answer for that message has already
 * been returned to the UI. Extraction is a write-path concern and has no
 * business adding latency to the read path the user is actually waiting
 * on. Errors are logged, never thrown into the caller's fire-and-forget
 * call (see index.js), so a bad extraction never surfaces as a broken
 * answer.
 */
export async function extractAndStoreFacts(db: Database.Database, coreMemory: CoreMemory | null, userMessage: string, { maxFacts = DEFAULT_MAX_FACTS }: { maxFacts?: number } = {}): Promise<number> {
    let facts: ExtractedFact[];
    try {
        const raw = await generate({ prompt: extractionPrompt(userMessage), jsonSchema: extractedFactsSchema(), think: false });
        facts = parseFacts(raw).filter(isValidExtractedFact);
    } catch (err) {
        logger.error('[memory] extraction failed:', err);
        return 0;
    }

    if (facts.length === 0) return 0;

    const insertFact = db.prepare<[string, string, number, string, string]>(`
        INSERT INTO facts (entity, claim, confidence, created_at, last_accessed_at, access_count)
        VALUES (?, ?, ?, ?, ?, 0)
    `);
    const insertVector = db.prepare<[bigint, Buffer]>(`INSERT INTO vec_facts (fact_id, embedding) VALUES (?, ?)`);

    // Embedding is the only part of this loop that's actually I/O (an
    // HTTP round trip to Ollama), so it's the only part worth running
    // concurrently. The DB writes below stay sequential since
    // better-sqlite3 is synchronous anyway. allSettled keeps one bad
    // embedding from taking down the rest of the batch.
    const embedded = await Promise.allSettled(
        facts.map(async (extracted) => ({ extracted, embedding: await embed(`${extracted.entity}: ${extracted.claim}`) }))
    );

    let stored = 0;
    for (const result of embedded) {
        if (result.status === 'rejected') {
            logger.error('[memory] failed to embed fact:', result.reason);
            continue;
        }
        const { extracted, embedding } = result.value;
        try {
            const encoded = encode(embedding);
            const createdAt = new Date().toISOString();
            const confidence = Math.min(Math.max(extracted.confidence, 0), 1);

            const factRow = db.transaction(() => {
                const info = insertFact.run(extracted.entity, extracted.claim, confidence, createdAt, createdAt);
                insertVector.run(BigInt(info.lastInsertRowid), encoded);
                return {
                    id: Number(info.lastInsertRowid),
                    entity: extracted.entity,
                    claim: extracted.claim,
                    confidence,
                    created_at: createdAt,
                    access_count: 0
                } as Fact;
            })();

            if (coreMemory) coreMemory.upsert(factRow);
            stored++;
        } catch (err) {
            logger.error('[memory] failed to store fact:', err);
        }
    }

    const evicted = pruneToCapacity(db, coreMemory, maxFacts);
    if (evicted > 0) {
        logger.info(`[memory] evicted ${evicted} lowest-scoring fact(s), over the ${maxFacts}-fact cap`);
    }

    return stored;
}
