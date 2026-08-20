const { app, Tray, Menu, BrowserWindow, ipcMain, nativeImage } = require('electron');
const path = require('path');

const { openDatabase, DB_PATH } = require('./db');
const { isPaused, setPaused } = require('./control');
const capture = require('./capture');
const ocr = require('./ocr');
const { runConsolidationPass, DEFAULT_RETENTION_DAYS, DEFAULT_MAX_FACTS } = require('./consolidate');
const { answerQuery } = require('./query');
const { CoreMemory } = require('./core-memory');

const CAPTURE_FPS = 1;
const CONSOLIDATE_INTERVAL_MS = 5 * 60 * 1000;
const CORE_MEMORY_CAPACITY = 100;

// Paused deliberately (see docs/status.md): focusing on the always-available
// ask-anything surface first rather than shipping capture + chat at once.
// The capture/consolidate code is left intact, not deleted — same schema,
// same pipeline, ready to re-enable. Query/chat works fully without it
// (retrieval just returns no facts and the model correctly abstains).
const CAPTURE_ENABLED = false;

let db;
let coreMemory;
let tray;
let queryWindow = null;
let consolidateTimer = null;

function statusText() {
    if (!CAPTURE_ENABLED) {
        const factCount = db.prepare('SELECT COUNT(*) AS c FROM facts').get().c;
        return [`Screen memory: disabled (chat-first phase)`, `Facts: ${factCount}`].join('\n');
    }
    const paused = isPaused(db);
    const eventCount = db.prepare('SELECT COUNT(*) AS c FROM events').get().c;
    const unconsolidated = db.prepare('SELECT COUNT(*) AS c FROM events WHERE consolidated = 0').get().c;
    const pendingPurge = db.prepare('SELECT COUNT(*) AS c FROM events WHERE consolidated = 1 AND ocr_text IS NOT NULL').get().c;
    const factCount = db.prepare('SELECT COUNT(*) AS c FROM facts').get().c;
    return [
        `Capture: ${paused ? 'PAUSED' : 'running'}`,
        `Events: ${eventCount} total, ${unconsolidated} awaiting consolidation, ${pendingPurge} within retention window`,
        `Facts: ${factCount}`
    ].join('\n');
}

function openQueryWindow() {
    if (queryWindow) {
        queryWindow.focus();
        return;
    }
    queryWindow = new BrowserWindow({
        width: 560,
        height: 420,
        title: 'Ask mybutler',
        frame: false,
        transparent: true,
        hasShadow: true,
        resizable: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        }
    });
    queryWindow.loadFile(path.join(__dirname, 'query-window.html'));
    queryWindow.on('closed', () => {
        queryWindow = null;
    });
}

function rebuildTrayMenu() {
    const items = [
        { label: statusText(), enabled: false },
        { type: 'separator' },
        { label: 'Ask...', click: openQueryWindow }
    ];

    if (CAPTURE_ENABLED) {
        const paused = isPaused(db);
        items.push({
            label: paused ? 'Resume capture' : 'Pause capture',
            click: () => {
                setPaused(db, !paused);
                rebuildTrayMenu();
            }
        });
    }

    items.push({ type: 'separator' }, { label: 'Quit', click: () => app.quit() });
    tray.setContextMenu(Menu.buildFromTemplate(items));
}

async function startConsolidationLoop() {
    const tick = async () => {
        try {
            const processed = await runConsolidationPass(db, coreMemory, { retentionDays: DEFAULT_RETENTION_DAYS, maxFacts: DEFAULT_MAX_FACTS });
            if (processed > 0) {
                console.log(`[consolidate] processed ${processed} event(s)`);
                rebuildTrayMenu();
            }
        } catch (err) {
            console.error('[consolidate] pass failed:', err);
        }
    };
    await tick();
    consolidateTimer = setInterval(tick, CONSOLIDATE_INTERVAL_MS);
}

app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
        app.dock.hide();
    }

    db = openDatabase();
    console.log(`[butler] database at ${DB_PATH}`);

    const existingFacts = db.prepare('SELECT * FROM facts').all();
    coreMemory = CoreMemory.fromFacts(existingFacts, CORE_MEMORY_CAPACITY);
    console.log(`[butler] core memory: ${coreMemory.size()} fact(s) loaded`);

    tray = new Tray(nativeImage.createEmpty());
    tray.setTitle('🎩');
    rebuildTrayMenu();

    ipcMain.handle('run-query', async (event, question) => answerQuery(db, coreMemory, question));

    if (CAPTURE_ENABLED) {
        await capture.startCapture(db, CAPTURE_FPS);
        await startConsolidationLoop();
    }

    setInterval(rebuildTrayMenu, 15000);
});

app.on('window-all-closed', (event) => {
    // Menu-bar app: stay alive with no windows open.
    event.preventDefault();
});

app.on('before-quit', async () => {
    if (consolidateTimer) clearInterval(consolidateTimer);
    if (CAPTURE_ENABLED) capture.stopCapture();
    await ocr.terminate();
    if (db) db.close();
});
