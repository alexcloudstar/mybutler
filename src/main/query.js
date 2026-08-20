const { generate } = require('./ollama');
const { search, compress } = require('./retrieval');

const MAX_HISTORY_TURNS = 6;

function formatHistory(history) {
    if (!history || history.length === 0) return '(no earlier turns in this conversation)';
    return history
        .slice(-MAX_HISTORY_TURNS)
        .map((turn) => `User: ${turn.question}\nButler: ${turn.answer}`)
        .join('\n\n');
}

function answerPrompt(question, context, history) {
    return `You are butler, a private local assistant. You have a memory of facts about the user, shown below — it may be empty, especially early on. You also have the recent turns of this conversation, so you can handle follow-ups ("what about X", "and the second one") naturally.

Facts from memory:
${context}

Recent conversation:
${formatHistory(history)}

Current question: ${question}

Rules:
- If the current question is about the user's personal facts/history (something you'd only know by remembering it) and the facts above answer it, answer directly using only those facts — no outside knowledge, no speculation.
- If the current question is about the user's personal facts/history and the facts above do NOT contain the answer, respond with exactly this sentence and nothing else: "I don't know, I have no record of that."
- If the current question is general conversation, a greeting, or something answerable from general knowledge (not about the user's personal history), respond normally and helpfully, like any assistant would. An empty memory does not mean you can't talk — it means you don't know anything about the user yet.
- Use the recent conversation only to understand what the current question is actually asking (pronouns, "the second one", follow-ups) — never to invent facts about the user that aren't in the memory list above.`;
}

async function answerQuery(db, coreMemory, question, history = []) {
    const start = Date.now();
    const retrieved = await search(db, coreMemory, question);
    const retrievalMs = Date.now() - start;
    const context = compress(retrieved);

    const prompt = answerPrompt(question, context, history);
    const raw = await generate({ prompt });
    const answer = raw.trim();
    const totalMs = Date.now() - start;

    return {
        question,
        answer,
        retrievedFacts: retrieved.map((r) => `${r.fact.entity}: ${r.fact.claim}`),
        retrievalMs,
        totalMs
    };
}

module.exports = { answerQuery };
