import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import type Database from 'better-sqlite3';

import { CoreMemory } from './core-memory';
import type { Fact } from '../shared/types';

// mock.module must run before the module under test imports '../llm/ollama',
// so extractAndStoreFacts is pulled in dynamically below, after the mock is
// registered (static imports are hoisted and would load the real ollama.ts
// first).
const generateMock = mock(async (): Promise<string> => '[]');
const embedMock = mock(async (_text: string): Promise<number[]> => new Array(768).fill(0.01));

mock.module('../llm/ollama', () => ({
    generate: generateMock,
    embed: embedMock
}));

const { extractAndStoreFacts } = await import('./memory-writer');

/**
 * better-sqlite3's native binding can't load under Bun's runtime yet
 * (github.com/oven-sh/bun/issues/4290), so `bun test` can't drive
 * memory-writer.ts against a real database. This fake implements just the
 * handful of `prepare`/`transaction` calls memory-writer.ts actually makes,
 * backed by a plain in-memory array, so the extraction/validation/pruning
 * logic under test still runs against its real SQL call sites.
 */
function createFakeDb(seedFacts: Fact[] = []) {
    const facts: Fact[] = [...seedFacts];
    let nextId = 1 + facts.reduce((max, f) => Math.max(max, f.id), 0);

    const db = {
        prepare(sql: string) {
            if (sql.includes('INSERT INTO facts')) {
                return {
                    run(entity: string, claim: string, confidence: number, createdAt: string, lastAccessedAt: string) {
                        const id = nextId++;
                        facts.push({ id, entity, claim, confidence, created_at: createdAt, last_accessed_at: lastAccessedAt, access_count: 0 });
                        return { lastInsertRowid: id };
                    }
                };
            }
            if (sql.includes('INSERT INTO vec_facts')) {
                return { run() {} };
            }
            if (sql.includes('COUNT(*)')) {
                return { get: () => ({ c: facts.length }) };
            }
            if (sql.includes('SELECT * FROM facts')) {
                return { all: () => [...facts] };
            }
            if (sql.includes('DELETE FROM facts')) {
                return {
                    run(id: number) {
                        const index = facts.findIndex((f) => f.id === id);
                        if (index !== -1) facts.splice(index, 1);
                    }
                };
            }
            if (sql.includes('DELETE FROM vec_facts')) {
                return { run() {} };
            }
            throw new Error(`fake db: unhandled SQL: ${sql}`);
        },
        transaction<T extends (...args: never[]) => unknown>(fn: T) {
            return (...args: Parameters<T>) => fn(...args);
        }
    };

    return { db: db as unknown as Database.Database, facts };
}

beforeEach(() => {
    generateMock.mockReset();
    embedMock.mockReset();
    embedMock.mockImplementation(async () => new Array(768).fill(0.01));
});

describe('extractAndStoreFacts', () => {
    test('stores every valid fact the model returns and reports how many were stored', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify([
                { entity: 'the user', claim: 'likes coffee', confidence: 0.9 },
                { entity: 'project X', claim: 'ships in March', confidence: 0.7 }
            ])
        );
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, 'I like coffee, project X ships in March');

        expect(stored).toBe(2);
        expect(facts.map((f) => ({ entity: f.entity, claim: f.claim, confidence: f.confidence }))).toEqual([
            { entity: 'the user', claim: 'likes coffee', confidence: 0.9 },
            { entity: 'project X', claim: 'ships in March', confidence: 0.7 }
        ]);
    });

    test('an empty array from the model stores nothing', async () => {
        generateMock.mockImplementation(async () => '[]');
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, 'hey there');

        expect(stored).toBe(0);
        expect(facts).toHaveLength(0);
    });

    test('tolerates the model wrapping the array in an object (defensive fallback)', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify({ facts: [{ entity: 'the user', claim: 'owns a bike', confidence: 0.8 }] })
        );
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, 'I own a bike');

        expect(stored).toBe(1);
        expect(facts[0]).toMatchObject({ entity: 'the user', claim: 'owns a bike', confidence: 0.8 });
    });

    test('tolerates the model returning a single bare fact object (defensive fallback)', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify({ entity: 'the user', claim: 'owns a cat', confidence: 0.6 })
        );
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, 'I own a cat');

        expect(stored).toBe(1);
        expect(facts[0]).toMatchObject({ entity: 'the user', claim: 'owns a cat', confidence: 0.6 });
    });

    test('invalid JSON from the model is treated as a failed extraction, not a thrown error', async () => {
        generateMock.mockImplementation(async () => 'not json at all');
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, 'garbled');

        expect(stored).toBe(0);
        expect(facts).toHaveLength(0);
    });

    test('facts missing a required field are dropped before storing', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify([
                { entity: '', claim: 'has no entity', confidence: 0.9 },
                { entity: 'the user', claim: '', confidence: 0.9 },
                { entity: 'the user', claim: 'valid fact', confidence: 0.9 }
            ])
        );
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, '...');

        expect(stored).toBe(1);
        expect(facts.map((f) => f.claim)).toEqual(['valid fact']);
    });

    test('confidence is clamped into [0, 1]', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify([
                { entity: 'a', claim: 'over-confident', confidence: 1.5 },
                { entity: 'b', claim: 'under-confident', confidence: -0.5 }
            ])
        );
        const { db, facts } = createFakeDb();

        await extractAndStoreFacts(db, null, '...');

        const byEntity = Object.fromEntries(facts.map((f) => [f.entity, f.confidence]));
        expect(byEntity.a).toBe(1);
        expect(byEntity.b).toBe(0);
    });

    test('a fact whose embedding call fails is skipped, the rest still stored', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify([
                { entity: 'a', claim: 'will fail to embed', confidence: 0.9 },
                { entity: 'b', claim: 'will embed fine', confidence: 0.9 }
            ])
        );
        embedMock.mockImplementation(async (text: string) => {
            if (text.startsWith('a:')) throw new Error('embedding service down');
            return new Array(768).fill(0.01);
        });
        const { db, facts } = createFakeDb();

        const stored = await extractAndStoreFacts(db, null, '...');

        expect(stored).toBe(1);
        expect(facts.map((f) => f.entity)).toEqual(['b']);
    });

    test('keeps core memory in sync when facts are stored', async () => {
        generateMock.mockImplementation(async () =>
            JSON.stringify([{ entity: 'the user', claim: 'likes tea', confidence: 0.9 }])
        );
        const { db } = createFakeDb();
        const coreMemory = new CoreMemory(10);

        await extractAndStoreFacts(db, coreMemory, 'I like tea');

        expect(coreMemory.size()).toBe(1);
    });

    test('prunes the lowest-scoring facts once the store exceeds maxFacts', async () => {
        // Seed the store at capacity with old, low-confidence facts, then
        // extract one new, high-confidence fact: the store should stay at
        // maxFacts, having evicted its weakest member for the new one.
        const oldDate = new Date(Date.now() - 365 * 86_400_000).toISOString();
        const seed: Fact[] = [0, 1, 2].map((i) => ({
            id: i + 1,
            entity: `old-${i}`,
            claim: `stale claim ${i}`,
            confidence: 0.1,
            created_at: oldDate,
            last_accessed_at: oldDate,
            access_count: 0
        }));
        const { db, facts } = createFakeDb(seed);

        generateMock.mockImplementation(async () =>
            JSON.stringify([{ entity: 'fresh', claim: 'brand new and confident', confidence: 1 }])
        );

        const stored = await extractAndStoreFacts(db, null, 'new info', { maxFacts: 3 });

        expect(stored).toBe(1);
        expect(facts).toHaveLength(3);
        expect(facts.map((f) => f.entity)).toContain('fresh');
    });
});
