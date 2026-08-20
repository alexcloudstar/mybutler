import { describe, expect, test } from 'bun:test';

import { RECENCY_HALF_LIFE_DAYS, scoreFact } from './scoring';
import type { Fact } from '../shared/types';

const NOW = new Date('2026-08-20T00:00:00.000Z').getTime();
const DAY_MS = 86_400_000;

function makeFact(overrides: Partial<Fact> = {}): Fact {
    return {
        id: 1,
        entity: 'the user',
        claim: 'likes coffee',
        confidence: 1,
        created_at: new Date(NOW).toISOString(),
        last_accessed_at: new Date(NOW).toISOString(),
        access_count: 0,
        ...overrides
    };
}

describe('scoreFact', () => {
    test('a brand-new, unaccessed, full-confidence fact scores exactly its confidence', () => {
        expect(scoreFact(makeFact({ confidence: 0.8 }), NOW)).toBeCloseTo(0.8, 10);
    });

    test('score is proportional to confidence', () => {
        const low = scoreFact(makeFact({ confidence: 0.2 }), NOW);
        const high = scoreFact(makeFact({ confidence: 0.8 }), NOW);
        expect(high).toBeCloseTo(low * 4, 10);
    });

    test('decays to half after exactly one half-life', () => {
        const created = NOW - RECENCY_HALF_LIFE_DAYS * DAY_MS;
        const fresh = scoreFact(makeFact({ confidence: 1, created_at: new Date(NOW).toISOString() }), NOW);
        const aged = scoreFact(makeFact({ confidence: 1, created_at: new Date(created).toISOString() }), NOW);
        expect(aged).toBeCloseTo(fresh / 2, 4);
    });

    test('older facts score lower than newer facts, all else equal', () => {
        const newer = scoreFact(makeFact({ created_at: new Date(NOW - DAY_MS).toISOString() }), NOW);
        const older = scoreFact(makeFact({ created_at: new Date(NOW - 30 * DAY_MS).toISOString() }), NOW);
        expect(older).toBeLessThan(newer);
    });

    test('a fact accessed more often scores higher than an identical one accessed less', () => {
        const untouched = scoreFact(makeFact({ access_count: 0 }), NOW);
        const reinforced = scoreFact(makeFact({ access_count: 10 }), NOW);
        expect(reinforced).toBeGreaterThan(untouched);
    });

    test('frequency boost is logarithmic: equal-sized access-count increases yield shrinking gains', () => {
        const at10 = scoreFact(makeFact({ access_count: 10 }), NOW);
        const at20 = scoreFact(makeFact({ access_count: 20 }), NOW);
        const at30 = scoreFact(makeFact({ access_count: 30 }), NOW);
        expect(at30 - at20).toBeLessThan(at20 - at10);
    });
});
