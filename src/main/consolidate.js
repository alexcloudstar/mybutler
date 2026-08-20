const { generate, embed } = require('./ollama');
const { encode } = require('./embedding-codec');
const { scoreFact } = require('./scoring');

const DEFAULT_BATCH_SIZE = 8;
const DEFAULT_RETENTION_DAYS = 3;

function extractedFactsSchema() {
    return {
        type: 'array',
        items: {
            type: 'object',
            properties: {
                event_index: { type: 'integer' },
                entity: { type: 'string' },
                claim: { type: 'string' },
                confidence: { type: 'number' }
            },
            required: ['event_index', 'entity', 'claim', 'confidence']
        }
    };
}

function consolidationPrompt(eventsBlock) {
    return `You are extracting discrete facts from raw screen-OCR text captured on the user's computer. Each numbered block below is one captured screen event: its app, window title, and OCR text.

Rules:
- Only extract facts that are EXPLICITLY stated in the text. Never infer, guess, or use outside knowledge.
- Each fact must be a short, self-contained claim about an entity (a person, project, tool, file, website, or topic).
- Assign a confidence from 0.0 to 1.0: 1.0 only for clear, unambiguous text; lower for OCR noise or ambiguous context.
- If an event has nothing fact-worthy (e.g. garbled OCR, blank UI chrome), skip it.
- Never invent an event_index that is not in the list below.
- Respond with ONLY a JSON array, no prose, no markdown fences. Each element:
  {"event_index": <int>, "entity": "<string>", "claim": "<string>", "confidence": <float>}
- If there are no extractable facts at all, respond with: []

Events:
${eventsBlock}`;
}

/**
 * Even with a JSON Schema forcing array shape, keep a defensive fallback:
 * try the plain array first, then an object wrapping an array, then a
 * single bare fact object. Cheap insurance against a model deviating.
 */
function parseFacts(raw) {
    const trimmed = raw.trim();
    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch (err) {
        throw new Error(`Model response was not valid JSON: ${trimmed.slice(0, 200)}`);
    }

    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
        if (Object.keys(parsed).length === 0) return [];
        const arrayValue = Object.values(parsed).find((v) => Array.isArray(v));
        if (arrayValue) return arrayValue;
        if ('event_index' in parsed && 'entity' in parsed) return [parsed];
    }
    throw new Error(`Model response had no array field or fact shape: ${trimmed.slice(0, 200)}`);
}

async function consolidateBatch(db, batch, coreMemory) {
    const eventsBlock = batch
        .map((event, index) => `[${index}] app=${event.app_name} window=${event.window_title || '?'} time=${event.timestamp}\n${event.ocr_text || ''}`)
        .join('\n---\n');

    const prompt = consolidationPrompt(eventsBlock);

    let facts;
    try {
        const raw = await generate({ prompt, jsonSchema: extractedFactsSchema(), think: false });
        facts = parseFacts(raw);
    } catch (err) {
        console.error('[consolidate] extraction failed, leaving batch unconsolidated:', err.message);
        return false;
    }

    const insertFact = db.prepare(`
        INSERT INTO facts (entity, claim, confidence, source_event_id, created_at, last_accessed_at, access_count)
        VALUES (?, ?, ?, ?, ?, ?, 0)
    `);
    const insertVector = db.prepare(`INSERT INTO vec_facts (fact_id, embedding) VALUES (?, ?)`);

    for (const extracted of facts) {
        const idx = extracted.event_index;
        if (typeof idx !== 'number' || idx < 0 || idx >= batch.length) continue;
        const sourceId = batch[idx].id;

        try {
            const embedding = await embed(`${extracted.entity}: ${extracted.claim}`);
            const encoded = encode(embedding);
            const createdAt = new Date().toISOString();
            const confidence = Math.min(Math.max(extracted.confidence, 0), 1);

            const factRow = db.transaction(() => {
                const info = insertFact.run(extracted.entity, extracted.claim, confidence, sourceId, createdAt, createdAt);
                insertVector.run(BigInt(info.lastInsertRowid), encoded);
                return { id: info.lastInsertRowid, entity: extracted.entity, claim: extracted.claim, confidence, created_at: createdAt, access_count: 0 };
            })();

            if (coreMemory) coreMemory.upsert(factRow);
        } catch (err) {
            console.error('[consolidate] failed to store fact:', err.message);
        }
    }

    // Mark the batch consolidated. Raw OCR text is kept for
    // retentionDays and purged by a separate aging pass (see
    // ageOutRawText), not nulled here — storage still ends up bounded, but
    // a bad extraction pass stays recoverable for a few days instead of
    // destroying its own source text immediately.
    const consolidatedAt = new Date().toISOString();
    const markConsolidated = db.prepare(`UPDATE events SET consolidated = 1, consolidated_at = ? WHERE id = ?`);
    db.transaction(() => {
        for (const event of batch) {
            markConsolidated.run(consolidatedAt, event.id);
        }
    })();

    return true;
}

function ageOutRawText(db, retentionDays) {
    const cutoff = new Date(Date.now() - retentionDays * 86400_000).toISOString();
    const result = db.prepare(`
        UPDATE events SET ocr_text = NULL
        WHERE consolidated = 1 AND ocr_text IS NOT NULL AND consolidated_at IS NOT NULL AND consolidated_at <= ?
    `).run(cutoff);
    return result.changes;
}

const DEFAULT_MAX_FACTS = 10000; // ~33MB of facts+embeddings at that size; see docs/architecture.md

/**
 * Keeps the store bounded by evicting the lowest-scoring facts once the
 * count exceeds maxFacts — the same scoreFact() formula used for ranking
 * and the core-memory set, just applied to "what to forget" instead of
 * "what to retrieve." Without this, storage growth is bounded only by
 * duplication never happening, which isn't a safe assumption.
 */
function pruneToCapacity(db, coreMemory, maxFacts) {
    const count = db.prepare(`SELECT COUNT(*) AS c FROM facts`).get().c;
    const over = count - maxFacts;
    if (over <= 0) return 0;

    const all = db.prepare(`SELECT * FROM facts`).all();
    const now = Date.now();
    all.sort((a, b) => scoreFact(a, now) - scoreFact(b, now));
    const toEvict = all.slice(0, over);

    const deleteFact = db.prepare(`DELETE FROM facts WHERE id = ?`);
    const deleteVector = db.prepare(`DELETE FROM vec_facts WHERE fact_id = ?`);
    db.transaction(() => {
        for (const fact of toEvict) {
            deleteFact.run(fact.id);
            deleteVector.run(BigInt(fact.id));
            if (coreMemory) coreMemory.remove(fact.id);
        }
    })();

    return toEvict.length;
}

async function runConsolidationPass(db, coreMemory, { batchSize = DEFAULT_BATCH_SIZE, retentionDays = DEFAULT_RETENTION_DAYS, maxFacts = DEFAULT_MAX_FACTS } = {}) {
    let totalProcessed = 0;

    while (true) {
        const batch = db.prepare(`SELECT * FROM events WHERE consolidated = 0 ORDER BY timestamp LIMIT ?`).all(batchSize);
        if (batch.length === 0) break;

        const succeeded = await consolidateBatch(db, batch, coreMemory);
        totalProcessed += batch.length;
        if (!succeeded) {
            // Stop this run instead of refetching the same failing batch
            // forever (the exact retry-storm bug the Swift V0 hit); a
            // later pass will retry it.
            console.error('[consolidate] stopping run after a failed batch; it remains unconsolidated for the next pass');
            break;
        }
    }

    const aged = ageOutRawText(db, retentionDays);
    if (aged > 0) {
        console.log(`[consolidate] purged raw text for ${aged} event(s) past the ${retentionDays}-day retention window`);
    }

    const evicted = pruneToCapacity(db, coreMemory, maxFacts);
    if (evicted > 0) {
        console.log(`[consolidate] evicted ${evicted} lowest-scoring fact(s), over the ${maxFacts}-fact cap`);
    }

    return totalProcessed;
}

module.exports = { runConsolidationPass, DEFAULT_BATCH_SIZE, DEFAULT_RETENTION_DAYS, DEFAULT_MAX_FACTS };
