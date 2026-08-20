function encode(vector: number[]): Buffer {
    const buffer = Buffer.alloc(vector.length * 4);
    for (let i = 0; i < vector.length; i++) {
        buffer.writeFloatLE(vector[i], i * 4);
    }
    return buffer;
}

function decode(buffer: Buffer): number[] {
    const count = buffer.length / 4;
    const vector = new Array(count);
    for (let i = 0; i < count; i++) {
        vector[i] = buffer.readFloatLE(i * 4);
    }
    return vector;
}

export { encode, decode };
