import { describe, expect, test } from 'bun:test';

import { compress, sanitizeForFTS, withinVectorDistance } from './retrieval';
import type { Fact, RetrievedFact } from '../shared/types';

function makeRetrieved(overrides: Partial<Fact> = {}): RetrievedFact {
    const fact: Fact = {
        id: 1,
        entity: 'the user',
        claim: 'likes coffee',
        confidence: 0.87,
        created_at: '2026-01-01T00:00:00.000Z',
        last_accessed_at: '2026-01-01T00:00:00.000Z',
        access_count: 0,
        ...overrides
    };
    return { fact, score: 1 };
}

describe('compress', () => {
    test('renders nothing-found as an explicit message, not an empty string', () => {
        expect(compress([])).toBe('(no relevant facts found in memory)');
    });

    test('renders each fact with entity, claim, confidence percentage, and recorded date', () => {
        const out = compress([makeRetrieved()]);
        expect(out).toBe('- the user: likes coffee [confidence 87%, recorded 2026-01-01T00:00:00.000Z]');
    });

    test('renders multiple facts as separate lines, in the given order', () => {
        const out = compress([
            makeRetrieved({ id: 1, entity: 'the user', claim: 'likes coffee' }),
            makeRetrieved({ id: 2, entity: 'project X', claim: 'ships in March' })
        ]);
        const lines = out.split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[0]).toContain('the user: likes coffee');
        expect(lines[1]).toContain('project X: ships in March');
    });
});

// Regression coverage for a real bug: a question about React's useEffect
// vs useCallback pulled in totally unrelated facts (from an earlier
// "write me an article" conversation) purely because the FTS query OR'd
// together throwaway words like "and"/"what"/"the", which matched almost
// every fact in the store. That falsely non-empty retrieval then forced
// the model into a slow reasoning pass over facts that had nothing to do
// with the question. sanitizeForFTS and withinVectorDistance are the two
// filters that stand between "relevant memory" and "everything matches".
describe('sanitizeForFTS', () => {
    test('drops common stopwords that would otherwise match nearly anything', () => {
        const out = sanitizeForFTS("what's the difference between useEffect and useCallback?");
        expect(out).not.toContain('"what"');
        expect(out).not.toContain('"the"');
        expect(out).not.toContain('"and"');
        expect(out).not.toContain('"s"');
    });

    test('keeps meaningful content words, OR-joined and quoted', () => {
        const out = sanitizeForFTS("what's the difference between useEffect and useCallback?");
        expect(out).toBe('"difference" OR "between" OR "useEffect" OR "useCallback"');
    });

    test('drops single-character tokens (e.g. the "s" split off a possessive)', () => {
        expect(sanitizeForFTS("what's this")).not.toContain('"s"');
    });

    test('returns an empty string when every token is a stopword, so keywordSearch can short-circuit', () => {
        expect(sanitizeForFTS('what is that')).toBe('');
    });

    test('stopword filtering is case-insensitive', () => {
        const out = sanitizeForFTS('The Event Loop');
        expect(out).not.toContain('"The"');
        expect(out).toContain('"Event"');
        expect(out).toContain('"Loop"');
    });
});

describe('withinVectorDistance', () => {
    test('accepts a close match', () => {
        expect(withinVectorDistance({ fact_id: 1, distance: 11.5 })).toBe(true);
    });

    test('rejects a distant, effectively unrelated match', () => {
        expect(withinVectorDistance({ fact_id: 1, distance: 20.8 })).toBe(false);
    });

    test('is inclusive at the exact threshold', () => {
        expect(withinVectorDistance({ fact_id: 1, distance: 20 })).toBe(true);
    });
});
