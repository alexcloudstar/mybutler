import { describe, expect, test } from 'bun:test';

import { decode, encode } from './embedding-codec';

describe('embedding-codec', () => {
    test('decode(encode(v)) round-trips within float32 precision', () => {
        const vector = [0, 1, -1, 0.5, -0.25, 3.14159, 1e-6, -1e6];
        const roundTripped = decode(encode(vector));

        expect(roundTripped).toHaveLength(vector.length);
        roundTripped.forEach((value, i) => {
            expect(value).toBeCloseTo(vector[i], 4);
        });
    });

    test('encode produces 4 bytes per dimension', () => {
        const vector = new Array(768).fill(0).map((_, i) => i / 768);
        expect(encode(vector).length).toBe(768 * 4);
    });

    test('encode/decode handle an empty vector', () => {
        expect(decode(encode([]))).toEqual([]);
    });
});
