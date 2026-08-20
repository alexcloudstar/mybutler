const { ipcRenderer } = require('electron');
const { computeDHash, hammingDistance } = require('./frame-hash');

// Pixel-hash pre-filter threshold: only skip frames whose 9x8 dHash is
// bit-for-bit IDENTICAL to the previous one. The Swift V0's eval found a
// looser threshold (Hamming distance <=3) silently dropped real content
// changes; porting that same threshold (<=1) here still wasn't strict
// enough — Chromium's canvas downscale interpolation apparently produces
// less-discriminative hashes than Core Graphics did, and two genuinely
// different test pages (different headings, different word counts) still
// hashed within distance 1 of each other, re-triggering the exact bug the
// Swift fix was supposed to prevent. Exact-match only is the safe choice;
// the real dedup that matters runs after OCR, on the extracted text.
const DEDUP_HAMMING_THRESHOLD = 0;

let video = null;
let fullCanvas = null;
let fullCtx = null;
let hashCanvas = null;
let hashCtx = null;
let lastHash = null;
let running = false;
let intervalMs = 1000;

async function start(sourceId, fps) {
    intervalMs = 1000 / fps;

    const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
            mandatory: {
                chromeMediaSource: 'desktop',
                chromeMediaSourceId: sourceId
            }
        }
    });

    stream.getVideoTracks().forEach((track) => {
        track.addEventListener('ended', () => console.error('capture track ended unexpectedly'));
    });

    video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    console.log('capture started, video track state:', stream.getVideoTracks()[0]?.readyState);

    fullCanvas = document.createElement('canvas');
    fullCtx = fullCanvas.getContext('2d');

    hashCanvas = document.createElement('canvas');
    hashCanvas.width = 9;
    hashCanvas.height = 8;
    hashCtx = hashCanvas.getContext('2d', { willReadFrequently: true });

    running = true;
    loop();
}

function stop() {
    running = false;
    if (video && video.srcObject) {
        video.srcObject.getTracks().forEach((t) => t.stop());
    }
    video = null;
    lastHash = null;
}

async function loop() {
    while (running) {
        try {
            await tick();
        } catch (err) {
            console.error('capture tick failed', err);
        }
        await new Promise((r) => setTimeout(r, intervalMs));
    }
}

// Actively samples whatever frame the <video> element currently holds on
// our own timer, rather than waiting for a "new frame" push event. This is
// the same fix the Swift V0 needed for ScreenCaptureKit: push-based
// delivery silently produced zero frames on low-motion content, since the
// underlying capture pipeline suppresses delivery when it doesn't detect
// enough of a pixel delta. Pulling on a fixed schedule sidesteps that.
let tickCount = 0;

async function tick() {
    tickCount++;
    if (!video) {
        console.log(`tick ${tickCount}: no video element`);
        return;
    }
    if (!video.videoWidth) {
        console.log(`tick ${tickCount}: video has no dimensions yet (readyState=${video.readyState})`);
        return;
    }

    const paused = await ipcRenderer.invoke('is-paused');
    if (paused) return;

    hashCtx.drawImage(video, 0, 0, 9, 8);
    const hash = computeDHash(hashCtx);
    const isDuplicate = lastHash !== null && hammingDistance(lastHash, hash) <= DEDUP_HAMMING_THRESHOLD;
    lastHash = hash;
    if (isDuplicate) {
        console.log(`tick ${tickCount}: duplicate, skipped`);
        return;
    }

    fullCanvas.width = video.videoWidth;
    fullCanvas.height = video.videoHeight;
    fullCtx.drawImage(video, 0, 0);
    const dataURL = fullCanvas.toDataURL('image/png');

    ipcRenderer.send('frame-captured', { dataURL, hash: hash.toString() });
    console.log(`tick ${tickCount}: sent frame, ${dataURL.length} bytes`);
}

ipcRenderer.on('start-capture', (event, { sourceId, fps }) => {
    start(sourceId, fps);
});

ipcRenderer.on('stop-capture', () => {
    stop();
});
