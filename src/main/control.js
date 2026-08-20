function isPaused(db) {
    const row = db.prepare("SELECT value FROM control WHERE key = 'is_paused'").get();
    return row ? row.value === 'true' : false;
}

function setPaused(db, paused) {
    db.prepare("UPDATE control SET value = ? WHERE key = 'is_paused'").run(paused ? 'true' : 'false');
}

module.exports = { isPaused, setPaused };
