function write(stream: NodeJS.WriteStream, message: string): void {
    stream.write(`${message}\n`);
}

export const logger = {
    info(message: string): void {
        write(process.stdout, message);
    },
    error(message: string, err?: unknown): void {
        const detail = err instanceof Error ? err.message : err !== undefined ? String(err) : undefined;
        write(process.stderr, detail ? `${message} ${detail}` : message);
    }
};
