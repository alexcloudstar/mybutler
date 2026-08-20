const { createWorker } = require('tesseract.js');
const { BUTLER_DIR } = require('./db');

let workerPromise = null;

function getWorker() {
    if (!workerPromise) {
        // Defaults to caching the ~5MB language file in process.cwd(),
        // which pollutes the repo when run from source. Keep it alongside
        // the database instead.
        workerPromise = createWorker('eng', 1, { cachePath: BUTLER_DIR });
    }
    return workerPromise;
}

async function recognizeText(dataURL) {
    const worker = await getWorker();
    const { data } = await worker.recognize(dataURL);
    return data.text;
}

async function terminate() {
    if (workerPromise) {
        const worker = await workerPromise;
        await worker.terminate();
        workerPromise = null;
    }
}

module.exports = { recognizeText, terminate };
