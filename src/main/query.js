const { generate } = require('./ollama');
const { search, compress } = require('./retrieval');

function answerPrompt(question, context) {
    return `You answer questions using ONLY the facts below, which are everything butler currently remembers. Memory may be incomplete.

Facts from memory:
${context}

Question: ${question}

Rules:
- You must give EXACTLY ONE of the two responses below. Never combine them, never hedge between them.
- Response type A: if the facts above directly state or clearly imply an answer, give a short, direct answer grounded only in those facts. Do not add outside knowledge, and do not speculate beyond what's written.
- Response type B: if the facts above do not contain the answer, respond with exactly this sentence and nothing else: "I don't know, I have no record of that."
- Never do both. Never say "I can infer" or "I don't know" in the same response as a direct answer.`;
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
