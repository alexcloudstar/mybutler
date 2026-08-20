import { app } from 'electron';
import type Database from 'better-sqlite3';

import { generate } from './ollama';
import { search, compress } from '../memory/retrieval';
import type { CoreMemory } from '../memory/core-memory';
import type { ConversationTurn, QueryResult } from '../shared/types';

const MAX_HISTORY_TURNS = 6;
// app.isPackaged is Electron's own dev-vs-production signal: true only
// for a packaged/distributed build. No separate env var to configure.
const IS_DEV = !app.isPackaged;

// A short, unnatural token is far more reliable for the model to
// reproduce verbatim than a full English sentence (which invites
// paraphrasing/punctuation drift). Abstention is detected against this
// marker, then swapped for the user-facing sentence below, so the
// renderer never has to guess at wording, it just reads `abstained`.
const ABSTENTION_MARKER = '[[NO_RECORD]]';
export const ABSTENTION_ANSWER = "I don't know, I have no record of that.";

function formatHistory(history: ConversationTurn[] | undefined): string {
    if (!history || history.length === 0) return '(no earlier turns in this conversation)';
    return history
        .slice(-MAX_HISTORY_TURNS)
        .map((turn) => `User: ${turn.question}\nButler: ${turn.answer}`)
        .join('\n\n');
}

function answerPrompt(question: string, context: string, history: ConversationTurn[] | undefined): string {
    return `You are butler, a private local assistant with a memory built from things you've been told and things you've observed. This memory is NOT necessarily about the user themselves: it may include facts about other people, projects, or things the user mentioned, and it may be empty, especially early on. Never assume a fact describes the user just because it's in memory; check whether it actually does. You also have the recent turns of this conversation, so you can handle follow-ups ("what about X", "and the second one") naturally.

Facts from memory (may be about the user, or about other people/things: judge each one):
${context}

Recent conversation:
${formatHistory(history)}

Current question: ${question}

Rules:
- If the current question is about the user's own personal facts/history (something you'd only know by remembering it) and a fact above clearly and specifically states that answer about the user (not about someone else with a different name), answer directly using only that fact. No outside knowledge, no speculation, and no assuming a third party's fact applies to the user.
- If the current question is about the user's own personal facts/history and no fact above clearly and specifically answers it about the user, respond with exactly this token and nothing else: ${ABSTENTION_MARKER}
- If the current question is general conversation, a greeting, or something answerable from general knowledge (not about the user's personal history), respond normally and helpfully, like any assistant would. An empty memory does not mean you can't talk: it means you don't know anything about the user yet.
- Use the recent conversation only to understand what the current question is actually asking (pronouns, "the second one", follow-ups), never to invent facts about the user that aren't in the memory list above.
- The "[confidence X%, recorded ...]" tags after each fact are for your own internal grounding only.${IS_DEV ? ' You may mention a fact\'s confidence or recorded date in your answer if it helps the user understand how sure you are (dev mode is on).' : ' Never repeat them, or any percentage/timestamp, in your answer to the user; speak naturally, the way a person recalling something would.'}`;
}

export async function answerQuery(
    db: Database.Database,
    coreMemory: CoreMemory | null,
    question: string,
    history: ConversationTurn[] = []
): Promise<QueryResult> {
    const start = Date.now();
    const retrieved = await search(db, coreMemory, question);
    const retrievalMs = Date.now() - start;
    const context = compress(retrieved);

    const prompt = answerPrompt(question, context, history);
    // Auto-weight the reasoning effort using a signal we already have for
    // free: whether retrieval found any candidate facts. Thinking mode's
    // real value showed up specifically when the model had to judge
    // whether a retrieved fact actually applies to "you" (the identity-
    // ambiguity case). That judgment only exists when there's something
    // retrieved to judge. Zero-recall questions (most general-knowledge
    // and small talk) have nothing ambiguous to weigh, so they skip the
    // extra reasoning pass entirely at no cost, since retrieval already
    // ran before this decision is made.
    const needsReasoning = retrieved.length > 0;
    const raw = await generate({ prompt, think: needsReasoning });
    const trimmed = raw.trim();
    // Tolerate the model wrapping the marker in quotes, since that's the
    // only realistic deviation for a token this short and unnatural.
    const abstained = trimmed.replace(/^["'\s]+|["'\s]+$/g, '') === ABSTENTION_MARKER;
    const answer = abstained ? ABSTENTION_ANSWER : trimmed;
    const totalMs = Date.now() - start;

    return {
        question,
        answer,
        retrievedFacts: retrieved.map((r) => `${r.fact.entity}: ${r.fact.claim}`),
        retrievalMs,
        totalMs,
        abstained
    };
}
