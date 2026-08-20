export type Fact = {
    id: number;
    entity: string;
    claim: string;
    confidence: number;
    created_at: string;
    last_accessed_at: string;
    access_count: number;
};

export type RetrievedFact = {
    fact: Fact;
    score: number;
};

export type ConversationTurn = {
    question: string;
    answer: string;
};

export type QueryResult = {
    question: string;
    answer: string;
    retrievedFacts: string[];
    retrievalMs: number;
    totalMs: number;
    abstained: boolean;
};
