import { scoreFact } from './scoring';
import { Fact } from './types';

type HeapEntry = { factId: number; score: number; fact: Fact };

/**
 * Bounded min-heap keeping the top-K facts by score, indexed by fact id
 * for O(log k) updates (not just inserts). This is the "core" memory tier
 * from the original architecture research: a small, always-current set of
 * the most important facts, available with zero retrieval cost — no FTS5
 * query, no vector search, just read the heap.
 *
 * Why a min-heap for a "top-K max" structure: the root is always the
 * WEAKEST member of the current top-K. A new fact only needs comparing
 * against that one weakest member to decide in/out — O(log k) either way,
 * instead of re-sorting or re-scanning the whole set.
 *
 * This is NOT the primary retrieval mechanism — it has no notion of
 * relevance to a specific query, only a query-independent importance
 * score. See scoring.js and retrieval.js for the query-time ranking.
 */
export class CoreMemory {
    capacity: number;
    heap: HeapEntry[];
    indexById: Map<number, number>;

    constructor(capacity: number = 100) {
        this.capacity = capacity;
        this.heap = []; // [{ factId, score, fact }]
        this.indexById = new Map(); // factId -> index in this.heap
    }

    size(): number {
        return this.heap.length;
    }

    _swap(i: number, j: number): void {
        [this.heap[i], this.heap[j]] = [this.heap[j], this.heap[i]];
        this.indexById.set(this.heap[i].factId, i);
        this.indexById.set(this.heap[j].factId, j);
    }

    _siftUp(i: number): void {
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (this.heap[parent].score <= this.heap[i].score) break;
            this._swap(parent, i);
            i = parent;
        }
    }

    _siftDown(i: number): void {
        const n = this.heap.length;
        while (true) {
            const left = 2 * i + 1;
            const right = 2 * i + 2;
            let smallest = i;
            if (left < n && this.heap[left].score < this.heap[smallest].score) smallest = left;
            if (right < n && this.heap[right].score < this.heap[smallest].score) smallest = right;
            if (smallest === i) break;
            this._swap(i, smallest);
            i = smallest;
        }
    }

    /** Insert or update a fact's position given its current score. */
    upsert(fact: Fact, now: number = Date.now()): void {
        const score = scoreFact(fact, now);
        const existingIndex = this.indexById.get(fact.id);

        if (existingIndex !== undefined) {
            const oldScore = this.heap[existingIndex].score;
            this.heap[existingIndex] = { factId: fact.id, score, fact };
            if (score < oldScore) this._siftUp(existingIndex);
            else this._siftDown(existingIndex);
            return;
        }

        if (this.heap.length < this.capacity) {
            this.heap.push({ factId: fact.id, score, fact });
            this.indexById.set(fact.id, this.heap.length - 1);
            this._siftUp(this.heap.length - 1);
            return;
        }

        // At capacity: only replace the current weakest member (the root).
        if (score > this.heap[0].score) {
            this.indexById.delete(this.heap[0].factId);
            this.heap[0] = { factId: fact.id, score, fact };
            this.indexById.set(fact.id, 0);
            this._siftDown(0);
        }
    }

    remove(factId: number): void {
        const index = this.indexById.get(factId);
        if (index === undefined) return;
        const last = this.heap.length - 1;
        this._swap(index, last);
        this.heap.pop();
        this.indexById.delete(factId);
        if (index < this.heap.length) {
            this._siftDown(index);
            this._siftUp(index);
        }
    }

    /** All facts currently in the core set, highest score first. */
    topFacts(): Fact[] {
        return [...this.heap].sort((a, b) => b.score - a.score).map((entry) => entry.fact);
    }

    /** Rebuild from scratch — call once at startup against the DB. */
    static fromFacts(facts: Fact[], capacity: number = 100): CoreMemory {
        const core = new CoreMemory(capacity);
        const now = Date.now();
        for (const fact of facts) core.upsert(fact, now);
        return core;
    }
}
