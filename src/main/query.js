const { generate } = require('./ollama');
const { search, compress } = require('./retrieval');

function answerPrompt(question, context) {
    return `You are butler, a private local assistant. You have a memory of facts about the user, shown below — it may be empty, especially early on.

Facts from memory:
${context}

Question: ${question}

Rules:
- If the question is about the user's personal facts/history (something you'd only know by remembering it) and the facts above answer it, answer directly using only those facts — no outside knowledge, no speculation.
- If the question is about the user's personal facts/history and the facts above do NOT contain the answer, respond with exactly this sentence and nothing else: "I don't know, I have no record of that."
- If the question is general conversation, a greeting, or something answerable from general knowledge (not about the user's personal history), respond normally and helpfully, like any assistant would. An empty memory does not mean you can't talk — it means you don't know anything about the user yet.
- Never invent facts about the user that aren't in the list above, in either case.`;
}

async function answerQuery(db, coreMemory, question) {
    const start = Date.now();
    const retrieved = await search(db, coreMemory, question);
    const retrievalMs = Date.now() - start;
    const context = compress(retrieved);

    const prompt = answerPrompt(question, context);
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
