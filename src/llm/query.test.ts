import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type Database from 'better-sqlite3';

import type { ConversationTurn, RetrievedFact } from '../shared/types';

// query.ts reads `app.isPackaged` from 'electron' at module load time, and
// electron's plain npm package (outside an actual Electron process) exports
// a binary path string, not an app object, so it must be mocked before
// query.ts is ever imported.
mock.module('electron', () => ({ app: { isPackaged: false } }));

// compress() is pure and safe to pull from the real module; search() needs
// a live db + embedding call, so it's replaced with a mock query.ts will
// receive instead.
const { compress: realCompress } = await import('../memory/retrieval');

type GenerateCall = { prompt: string; model?: string; jsonSchema?: object | null; think?: boolean };

const generateMock = mock(async (_opts: GenerateCall): Promise<string> => 'a normal answer');
mock.module('./ollama', () => ({ generate: generateMock }));

const searchMock = mock(async (): Promise<RetrievedFact[]> => []);
mock.module('../memory/retrieval', () => ({ search: searchMock, compress: realCompress }));

const { answerQuery, ABSTENTION_ANSWER } = await import('./query');

const FAKE_DB = {} as unknown as Database.Database;

function retrievedFact(entity: string, claim: string): RetrievedFact {
    return {
        fact: {
            id: 1,
            entity,
            claim,
            confidence: 0.9,
            created_at: '2026-01-01T00:00:00.000Z',
            last_accessed_at: '2026-01-01T00:00:00.000Z',
            access_count: 0
        },
        score: 1
    };
}

beforeEach(() => {
    generateMock.mockReset();
    generateMock.mockImplementation(async () => 'a normal answer');
    searchMock.mockReset();
    searchMock.mockImplementation(async () => []);
});

describe('answerQuery', () => {
    test('returns the model output as the answer when nothing was abstained', async () => {
        generateMock.mockImplementation(async () => '  Hello! How can I help?  ');

        const result = await answerQuery(FAKE_DB, null, 'hi there');

        expect(result.answer).toBe('Hello! How can I help?');
        expect(result.abstained).toBe(false);
    });

    test('detects the abstention marker and swaps in the user-facing sentence', async () => {
        generateMock.mockImplementation(async () => '[[NO_RECORD]]');

        const result = await answerQuery(FAKE_DB, null, 'what is my dog\'s name?');

        expect(result.abstained).toBe(true);
        expect(result.answer).toBe(ABSTENTION_ANSWER);
    });

    test('tolerates the model wrapping the abstention marker in quotes/whitespace', async () => {
        generateMock.mockImplementation(async () => `  "[[NO_RECORD]]"  `);

        const result = await answerQuery(FAKE_DB, null, 'what is my dog\'s name?');

        expect(result.abstained).toBe(true);
        expect(result.answer).toBe(ABSTENTION_ANSWER);
    });

    test('does not treat a real answer that merely mentions the marker text as abstention', async () => {
        generateMock.mockImplementation(async () => "I'm not sure, but that's not the same as [[NO_RECORD]] literally.");

        const result = await answerQuery(FAKE_DB, null, 'follow-up question');

        expect(result.abstained).toBe(false);
    });

    test('includes retrieved facts in the result, formatted as "entity: claim"', async () => {
        searchMock.mockImplementation(async () => [retrievedFact('the user', 'likes coffee'), retrievedFact('project X', 'ships in March')]);

        const result = await answerQuery(FAKE_DB, null, 'what do you know?');

        expect(result.retrievedFacts).toEqual(['the user: likes coffee', 'project X: ships in March']);
    });

    test('enables reasoning only when retrieval found candidate facts', async () => {
        searchMock.mockImplementation(async () => []);
        await answerQuery(FAKE_DB, null, 'general question');
        expect(generateMock.mock.calls.at(-1)?.[0]).toMatchObject({ think: false });

        searchMock.mockImplementation(async () => [retrievedFact('the user', 'likes coffee')]);
        await answerQuery(FAKE_DB, null, 'personal question');
        expect(generateMock.mock.calls.at(-1)?.[0]).toMatchObject({ think: true });
    });

    test('folds recent conversation history into the prompt sent to the model', async () => {
        const history: ConversationTurn[] = [{ question: 'what is 2+2?', answer: '4' }];

        await answerQuery(FAKE_DB, null, 'and what about 3+3?', history);

        const prompt = generateMock.mock.calls.at(-1)?.[0]?.prompt as string;
        expect(prompt).toContain('User: what is 2+2?');
        expect(prompt).toContain('Butler: 4');
        expect(prompt).toContain('Current question: and what about 3+3?');
    });

    test('only the most recent 6 history turns are included in the prompt', async () => {
        const history: ConversationTurn[] = Array.from({ length: 8 }, (_, i) => ({
            question: `question ${i}`,
            answer: `answer ${i}`
        }));

        await answerQuery(FAKE_DB, null, 'latest question', history);

        const prompt = generateMock.mock.calls.at(-1)?.[0]?.prompt as string;
        expect(prompt).not.toContain('question 0');
        expect(prompt).not.toContain('question 1');
        expect(prompt).toContain('question 2');
        expect(prompt).toContain('question 7');
    });

    test('reports non-negative timing fields', async () => {
        const result = await answerQuery(FAKE_DB, null, 'hi');
        expect(result.retrievalMs).toBeGreaterThanOrEqual(0);
        expect(result.totalMs).toBeGreaterThanOrEqual(result.retrievalMs);
    });
});
