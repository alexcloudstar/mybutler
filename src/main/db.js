const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const sqliteVec = require('sqlite-vec');

// Separate data directory from the screen-recording variant (~/.butler) —
// these are two independent app variants now, not meant to share a DB file.
const BUTLER_DIR = path.join(os.homedir(), '.mybutler');
const DB_PATH = path.join(BUTLER_DIR, 'memory.sqlite');

const EMBEDDING_DIM = 768; // nomic-embed-text

const SCHEMA_V1 = `
CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    app_name TEXT NOT NULL,
    window_title TEXT,
    ocr_text TEXT,
    frame_hash TEXT,
    consolidated INTEGER NOT NULL DEFAULT 0,
    consolidated_at TEXT
);

CREATE INDEX idx_events_consolidated ON events(consolidated);
CREATE INDEX idx_events_timestamp ON events(timestamp);

CREATE VIRTUAL TABLE events_fts USING fts5(
    ocr_text,
    content='events',
    content_rowid='id'
);

CREATE TRIGGER events_ai AFTER INSERT ON events BEGIN
    INSERT INTO events_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
END;

CREATE TRIGGER events_ad AFTER DELETE ON events BEGIN
    INSERT INTO events_fts(events_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
END;

CREATE TRIGGER events_au AFTER UPDATE ON events BEGIN
    INSERT INTO events_fts(events_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
    INSERT INTO events_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
END;

-- last_accessed_at + access_count drive the self-weighting memory score
-- (recency decay x frequency reinforcement, applied at retrieval time in
-- retrieval.js) — see docs/architecture.md for the reasoning.
CREATE TABLE facts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    claim TEXT NOT NULL,
    confidence REAL NOT NULL,
    source_event_id INTEGER REFERENCES events(id),
    created_at TEXT NOT NULL,
    last_accessed_at TEXT NOT NULL,
    access_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_facts_entity ON facts(entity);
CREATE INDEX idx_facts_created_at ON facts(created_at);

CREATE VIRTUAL TABLE facts_fts USING fts5(
    entity,
    claim,
    content='facts',
    content_rowid='id'
);

CREATE TRIGGER facts_ai AFTER INSERT ON facts BEGIN
    INSERT INTO facts_fts(rowid, entity, claim) VALUES (new.id, new.entity, new.claim);
END;

CREATE TRIGGER facts_ad AFTER DELETE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, entity, claim) VALUES ('delete', old.id, old.entity, old.claim);
END;

CREATE TRIGGER facts_au AFTER UPDATE ON facts BEGIN
    INSERT INTO facts_fts(facts_fts, rowid, entity, claim) VALUES ('delete', old.id, old.entity, old.claim);
    INSERT INTO facts_fts(rowid, entity, claim) VALUES (new.id, new.entity, new.claim);
END;

-- sqlite-vec virtual table: exact (not approximate) KNN over embeddings,
-- compiled + SIMD-accelerated. Replaces a hand-rolled JS brute-force loop
-- that decoded every embedding BLOB and computed cosine similarity in
-- interpreted code — same O(n) algorithm, much faster constant factor,
-- and exact search is the right tradeoff at personal-memory scale (an
-- approximate/ANN index risks silently missing the correct fact).
CREATE VIRTUAL TABLE vec_facts USING vec0(
    fact_id INTEGER PRIMARY KEY,
    embedding FLOAT[${EMBEDDING_DIM}]
);

CREATE TABLE control (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

INSERT INTO control (key, value) VALUES ('is_paused', 'false');
`;

function tableExists(db, name) {
    return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
}

function openDatabase() {
    fs.mkdirSync(BUTLER_DIR, { recursive: true });
    const db = new Database(DB_PATH, { allowExtension: true });
    sqliteVec.load(db);
    db.pragma('journal_mode = WAL');

    if (!tableExists(db, 'events')) {
        db.exec(SCHEMA_V1);
    }
    db.prepare(`INSERT OR IGNORE INTO control (key, value) VALUES ('is_paused', 'false')`).run();

    return db;
}

module.exports = { openDatabase, DB_PATH, BUTLER_DIR, EMBEDDING_DIM };
