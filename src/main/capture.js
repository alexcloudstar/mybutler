const { BrowserWindow, ipcMain, desktopCapturer, systemPreferences } = require('electron');
const path = require('path');
const activeWin = require('active-win');
const { recognizeText } = require('./ocr');
const { isPaused } = require('./control');

let captureWindow = null;
let lastLoggedText = null;
let handlersRegistered = false;

function registerHandlers(db) {
    if (handlersRegistered) return;
    ipcMain.handle('is-paused', () => isPaused(db));
    ipcMain.on('frame-captured', (event, payload) => {
        handleFrame(db, payload).catch((err) => console.error('frame handling failed:', err));
    });
    handlersRegistered = true;
}

async function startCapture(db, fps = 1) {
    if (captureWindow) return;

    if (process.platform === 'darwin') {
        const status = systemPreferences.getMediaAccessStatus('screen');
        if (status !== 'granted') {
            console.log(
                'Screen recording permission is required. macOS will prompt when capture starts; ' +
                'approve it in System Settings > Privacy & Security > Screen Recording, then restart butler.'
            );
        }
    }

    registerHandlers(db);

    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    if (sources.length === 0) {
        throw new Error('No screen source available to capture.');
    }
    const source = sources[0];

    captureWindow = new BrowserWindow({
        // `show: false` (even with backgroundThrottling disabled) still let
        // Chromium's video decode pipeline freeze the <video> element's
        // frame after the first one — the tick loop's setTimeout kept
        // firing, canvas draws kept happening, but they kept reading the
        // same stale decoded frame, so the pixel-hash pre-filter reported
        // every subsequent frame as an exact duplicate. Positioning the
        // window off-screen while leaving it "shown" makes Chromium treat
        // it as a fully active window (rendering-wise) without it being
        // visible to the user; this is the standard fix for hidden-window
        // video capture in Electron.
        show: true,
        x: -10000,
        y: -10000,
        width: 1,
        height: 1,
        skipTaskbar: true,
        focusable: false,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false
        }
    });
    // The hidden capture window's renderer console isn't visible anywhere
    // otherwise; forward it so a silently-dying capture loop is debuggable.
    captureWindow.webContents.on('console-message', (event, level, message) => {
        console.log('[capture-renderer]', message);
    });

    await captureWindow.loadFile(path.join(__dirname, 'capture-window.html'));
    captureWindow.webContents.send('start-capture', { sourceId: source.id, fps });

    console.log(`[capture] started at ${fps} fps, logging to butler.sqlite`);
}

function stopCapture() {
    if (!captureWindow) return;
    captureWindow.webContents.send('stop-capture');
    captureWindow.close();
    captureWindow = null;
    lastLoggedText = null;
    console.log('[capture] stopped');
}

async function handleFrame(db, { dataURL, hash }) {
    const text = await recognizeText(dataURL);
    const normalized = (text || '').trim();
    if (!normalized) return;

    // Second-stage dedup on extracted text, same as the Swift V0: the
    // pixel-hash pre-filter only catches near-identical frames; this is
    // the check that actually determines whether content is new.
    if (normalized === lastLoggedText) return;
    lastLoggedText = normalized;

    let appName = 'Unknown';
    let windowTitle = null;
    try {
        const win = await activeWin();
        if (win) {
            appName = (win.owner && win.owner.name) || 'Unknown';
            windowTitle = win.title || null;
        }
    } catch (err) {
        console.error('active-win failed:', err);
    }

    const timestamp = new Date().toISOString();
    db.prepare(`
        INSERT INTO events (timestamp, app_name, window_title, ocr_text, frame_hash, consolidated)
        VALUES (?, ?, ?, ?, ?, 0)
    `).run(timestamp, appName, windowTitle, text, hash);

    console.log(`[capture] logged event from ${appName} (${text.length} chars)`);
}

function isCapturing() {
    return captureWindow !== null;
}

module.exports = { startCapture, stopCapture, isCapturing };
