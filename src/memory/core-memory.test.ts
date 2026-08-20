import { describe, expect, test } from 'bun:test';

import { CoreMemory } from './core-memory';
import type { Fact } from '../shared/types';

const NOW = Date.now();

// confidence alone drives the score at a fixed `now` with access_count 0,
// since recencyDecay and frequencyBoost both collapse to 1: keeps these
// tests readable without hand-computing the scoring formula.
function makeFact(id: number, confidence: number): Fact {
    return {
        id,
        entity: `entity-${id}`,
        claim: `claim-${id}`,
        confidence,
        created_at: new Date(NOW).toISOString(),
        last_accessed_at: new Date(NOW).toISOString(),
        access_count: 0
    };
}

function idsIn(core: CoreMemory): number[] {
    return core.heap.map((entry) => entry.factId).sort((a, b) => a - b);
}

describe('CoreMemory', () => {
    test('starts empty', () => {
        expect(new CoreMemory(3).size()).toBe(0);
    });

    test('upsert below capacity keeps every fact', () => {
        const core = new CoreMemory(5);
        core.upsert(makeFact(1, 0.9), NOW);
        core.upsert(makeFact(2, 0.1), NOW);
        expect(core.size()).toBe(2);
        expect(idsIn(core)).toEqual([1, 2]);
    });

    test('at capacity, a higher-scoring fact evicts the current weakest', () => {
        const core = new CoreMemory(3);
        core.upsert(makeFact(1, 0.9), NOW);
        core.upsert(makeFact(2, 0.5), NOW);
        core.upsert(makeFact(3, 0.1), NOW); // weakest
        core.upsert(makeFact(4, 0.7), NOW); // beats fact 3

        expect(core.size()).toBe(3);
        expect(idsIn(core)).toEqual([1, 2, 4]);
    });

    test('at capacity, a fact scoring below every current member is rejected', () => {
        const core = new CoreMemory(3);
        core.upsert(makeFact(1, 0.9), NOW);
        core.upsert(makeFact(2, 0.5), NOW);
        core.upsert(makeFact(3, 0.3), NOW);
        core.upsert(makeFact(4, 0.05), NOW); // weaker than all

        expect(core.size()).toBe(3);
        expect(idsIn(core)).toEqual([1, 2, 3]);
    });

    test('re-upserting an existing fact updates its score without growing the set', () => {
        const core = new CoreMemory(3);
        core.upsert(makeFact(1, 0.9), NOW);
        core.upsert(makeFact(2, 0.5), NOW);
        core.upsert(makeFact(3, 0.3), NOW);

        // fact 1's score drops so low that a later insert should beat it.
        core.upsert(makeFact(1, 0.01), NOW);
        core.upsert(makeFact(4, 0.2), NOW);

        expect(core.size()).toBe(3);
        expect(idsIn(core)).toEqual([2, 3, 4]);
    });

    test('remove drops a fact and frees a capacity slot', () => {
        const core = new CoreMemory(2);
        core.upsert(makeFact(1, 0.9), NOW);
        core.upsert(makeFact(2, 0.5), NOW);
        core.remove(1);

        expect(core.size()).toBe(1);
        expect(idsIn(core)).toEqual([2]);

        core.upsert(makeFact(3, 0.01), NOW);
        expect(core.size()).toBe(2);
        expect(idsIn(core)).toEqual([2, 3]);
    });

    test('removing an id that is not present is a no-op', () => {
        const core = new CoreMemory(2);
        core.upsert(makeFact(1, 0.9), NOW);
        core.remove(999);
        expect(core.size()).toBe(1);
    });

    test('fromFacts rebuilds the top-K set from a full fact list', () => {
        const facts = [makeFact(1, 0.2), makeFact(2, 0.9), makeFact(3, 0.5), makeFact(4, 0.1)];
        const core = CoreMemory.fromFacts(facts, 2);

        expect(core.size()).toBe(2);
        expect(idsIn(core)).toEqual([2, 3]);
    });
});
