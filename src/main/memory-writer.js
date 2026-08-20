const { generate, embed } = require('./ollama');
const { encode } = require('./embedding-codec');
const { scoreFact } = require('./scoring');

// ~33MB of facts+embeddings at this size — see docs/architecture.md.
const DEFAULT_MAX_FACTS = 10000;

function extractedFactsSchema() {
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

function extractionPrompt(userMessage) {
    return `The user just said the following to a private local assistant. Extract any facts they explicitly stated that are worth remembering for later (their own preferences, history, ongoing projects, or external facts they shared about themselves or people/things they mentioned).

Rules:
- Only extract facts EXPLICITLY stated by the user in this message. Never infer, guess, or use outside knowledge.
- Do NOT extract general knowledge, trivia, or facts that don't relate to the user's own context, even if the message mentions them.
- Each fact needs an entity (who or what it's about — often "the user", but can be a person/project/thing they mentioned), a short self-contained claim, and a confidence from 0.0 to 1.0 (1.0 only for clear, unambiguous statements).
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
        if ('entity' in parsed && 'claim' in parsed) return [parsed];
    }
    throw new Error(`Model response had no array field or fact shape: ${trimmed.slice(0, 200)}`);
}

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

/**
 * Distills a single chat message into facts and stores them. Meant to be
 * called fire-and-forget, after the answer for that message has already
 * been returned to the UI — extraction is a write-path concern and has no
 * business adding latency to the read path the user is actually waiting
 * on. Errors are logged, never thrown into the caller's fire-and-forget
 * call (see index.js), so a bad extraction never surfaces as a broken
 * answer.
 */
async function extractAndStoreFacts(db, coreMemory, userMessage, { maxFacts = DEFAULT_MAX_FACTS } = {}) {
    let facts;
    try {
        const raw = await generate({ prompt: extractionPrompt(userMessage), jsonSchema: extractedFactsSchema(), think: false });
        facts = parseFacts(raw);
    } catch (err) {
        console.error('[memory] extraction failed:', err.message);
        return 0;
    }

    if (facts.length === 0) return 0;

    const insertFact = db.prepare(`
        INSERT INTO facts (entity, claim, confidence, created_at, last_accessed_at, access_count)
        VALUES (?, ?, ?, ?, ?, 0)
    `);
    const insertVector = db.prepare(`INSERT INTO vec_facts (fact_id, embedding) VALUES (?, ?)`);

    let stored = 0;
    for (const extracted of facts) {
        if (!extracted.entity || !extracted.claim) continue;
        try {
            const embedding = await embed(`${extracted.entity}: ${extracted.claim}`);
            const encoded = encode(embedding);
            const createdAt = new Date().toISOString();
            const confidence = Math.min(Math.max(extracted.confidence, 0), 1);

            const factRow = db.transaction(() => {
                const info = insertFact.run(extracted.entity, extracted.claim, confidence, createdAt, createdAt);
                insertVector.run(BigInt(info.lastInsertRowid), encoded);
                return { id: info.lastInsertRowid, entity: extracted.entity, claim: extracted.claim, confidence, created_at: createdAt, access_count: 0 };
            })();

            if (coreMemory) coreMemory.upsert(factRow);
            stored++;
        } catch (err) {
            console.error('[memory] failed to store fact:', err.message);
        }
    }

    const evicted = pruneToCapacity(db, coreMemory, maxFacts);
    if (evicted > 0) {
        console.log(`[memory] evicted ${evicted} lowest-scoring fact(s), over the ${maxFacts}-fact cap`);
    }

    return stored;
}

module.exports = { extractAndStoreFacts, DEFAULT_MAX_FACTS };
