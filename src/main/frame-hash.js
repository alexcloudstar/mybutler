// Difference hash (dHash), ported from the Swift V0's FrameHasher: downsize
// a frame to 9x8 and encode whether each pixel is brighter than its right
// neighbor as one bit. Cheap, and — per the Swift eval — only reliable as a
// pre-filter for truly frozen frames; real dedup happens on extracted text.
// Uses BigInt since JS bitwise ops on Number are 32-bit only and this is a
// 64-bit hash.

function computeDHash(ctx) {
    const { data } = ctx.getImageData(0, 0, 9, 8);
    const gray = new Float64Array(9 * 8);
    for (let i = 0; i < 9 * 8; i++) {
        const r = data[i * 4];
        const g = data[i * 4 + 1];
        const b = data[i * 4 + 2];
        gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    let hash = 0n;
    let bitIndex = 0n;
    for (let row = 0; row < 8; row++) {
        for (let col = 0; col < 8; col++) {
            const left = gray[row * 9 + col];
            const right = gray[row * 9 + col + 1];
            if (left > right) {
                hash |= (1n << bitIndex);
            }
            bitIndex += 1n;
        }
    }
    return hash;
}

function hammingDistance(a, b) {
    let x = a ^ b;
    let count = 0;
    while (x > 0n) {
        count += Number(x & 1n);
        x >>= 1n;
    }
    return count;
}

module.exports = { computeDHash, hammingDistance };
