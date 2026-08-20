import { Fact } from '../shared/types';

// Self-weighting memory score: how "important" a fact is right now,
// independent of any specific query. Same formula drives three things:
//   - re-ranking retrieval results (blended with query relevance)
//   - which facts stay in the fast, no-query "core" set (core-memory.ts)
//   - which facts get evicted first when the store exceeds MAX_FACTS
//
// score = confidence x recencyDecay x frequencyBoost
//   - confidence: how sure the extraction was (0-1, already stored)
//   - recencyDecay: exponential falloff since created_at. Older facts are
//     statistically more likely to be stale ("meeting is Thursday" from
//     3 weeks ago probably isn't true anymore). Long half-life (14 days)
//     so it only meaningfully discounts genuinely old facts.
//   - frequencyBoost: log-scaled reinforcement from access_count. A fact
//     that keeps getting retrieved/confirmed is more likely to still
//     matter than one touched once and never again.
export const RECENCY_HALF_LIFE_DAYS = 14;

export function scoreFact(fact: Fact, now: number = Date.now()): number {
    const ageDays = (now - new Date(fact.created_at).getTime()) / 86400_000;
    const recencyDecay = Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
    const frequencyBoost = 1 + Math.log(1 + (fact.access_count || 0));
    return fact.confidence * recencyDecay * frequencyBoost;
}
