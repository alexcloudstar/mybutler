import { app, Tray, Menu, BrowserWindow, ipcMain, nativeImage, dialog } from 'electron';
import type { MenuItemConstructorOptions, IpcMainInvokeEvent } from 'electron';
import path from 'path';
import type Database from 'better-sqlite3';

import { openDatabase, DB_PATH } from '../db/db';
import { logger } from '../shared/logger';
import { answerQuery } from '../llm/query';
import { CoreMemory } from '../memory/core-memory';
import { extractAndStoreFacts } from '../memory/memory-writer';
import type { Fact, ConversationTurn } from '../shared/types';

const CORE_MEMORY_CAPACITY = 100;

let db: Database.Database;
let coreMemory: CoreMemory;
let tray: Tray;
let queryWindow: BrowserWindow | null = null;

function statusText(): string {
    const factCount = db.prepare<unknown[], { c: number }>('SELECT COUNT(*) AS c FROM facts').get()!.c;
    return [`Facts remembered: ${factCount}`].join('\n');
}

function openQueryWindow(): void {
    if (queryWindow) {
        // .focus() alone doesn't reliably raise the window when another
        // app is active: this is a dock-hidden agent app (app.dock.hide()),
        // so macOS won't hand it activation without being asked explicitly.
        if (process.platform === 'darwin') app.focus({ steal: true });
        if (queryWindow.isMinimized()) queryWindow.restore();
        queryWindow.show();
        queryWindow.focus();
        return;
    }
    queryWindow = new BrowserWindow({
        // Larger than the 560x420 panel drawn in query-window.html so the
        // panel's drop shadow has room to render without the window's own
        // edge clipping it (that clipping was showing up as scrollbars).
        width: 640,
        height: 500,
        title: 'Ask mybutler',
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        // hasShadow:true was casting macOS's native shadow around the
        // full rectangular window bounds (640x500), which doesn't match
        // the smaller rounded panel drawn inside it (560x420, 18px
        // radius); that mismatch was the "weird black outline" artifact.
        hasShadow: false,
        resizable: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    // No setAlwaysOnTop here: a newly created/shown window is already the
    // frontmost window on macOS, which is all "on top when opened" needs.
    // 'screen-saver'-level pinning (tried earlier) kept it above literally
    // everything even after losing focus, and also visually corrupted the
    // transparent/rounded-corner window (compositor glitches at that
    // window level). Normal window layering already does the right thing:
    // recedes behind whatever the user focuses next.
    queryWindow.loadFile(path.join(__dirname, '..', 'renderer', 'query-window', 'query-window.html'));
    queryWindow.on('closed', () => {
        queryWindow = null;
    });
}

function rebuildTrayMenu(): void {
    const items: MenuItemConstructorOptions[] = [
        { label: statusText(), enabled: false },
        { type: 'separator' },
        { label: 'Ask...', click: openQueryWindow },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() }
    ];
    tray.setContextMenu(Menu.buildFromTemplate(items));
}

app.whenReady().then(async () => {
    try {
        if (process.platform === 'darwin') {
            app.dock.hide();
        }

        db = openDatabase();
        logger.info(`[butler] database at ${DB_PATH}`);

        const existingFacts = db.prepare<unknown[], Fact>('SELECT * FROM facts').all();
        coreMemory = CoreMemory.fromFacts(existingFacts, CORE_MEMORY_CAPACITY);
        logger.info(`[butler] core memory: ${coreMemory.size()} fact(s) loaded`);

        tray = new Tray(nativeImage.createEmpty());
        tray.setTitle('🎩');
        rebuildTrayMenu();

        ipcMain.handle('run-query', async (event: IpcMainInvokeEvent, question: string, history: ConversationTurn[]) => {
            const result = await answerQuery(db, coreMemory, question, history);
            // Fire-and-forget: extraction is a write-path concern and must
            // never add latency to the answer the user is actually waiting
            // on. Errors are logged inside extractAndStoreFacts itself, not
            // swallowed silently and not allowed to surface as a broken
            // answer for a request that already succeeded.
            extractAndStoreFacts(db, coreMemory, question).then((stored) => {
                if (stored > 0) {
                    logger.info(`[memory] stored ${stored} new fact(s) from this message`);
                    rebuildTrayMenu();
                }
            }).catch((err) => logger.error('[memory] extraction pipeline failed:', err));
            return result;
        });

        setInterval(rebuildTrayMenu, 15000);
    } catch (err) {
        logger.error('[butler] startup failed:', err);
        dialog.showErrorBox('mybutler failed to start', err instanceof Error ? err.message : String(err));
        app.quit();
    }
});

app.on('window-all-closed', () => {
    // Menu-bar app: stay alive with no windows open. Electron's
    // window-all-closed listener takes no event and has no preventable
    // default here: merely having a listener registered is what
    // suppresses the automatic quit-on-last-window-closed behavior.
});

app.on('before-quit', () => {
    if (db) db.close();
});
