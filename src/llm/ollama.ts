import { logger } from '../shared/logger';

const BASE_URL = 'http://localhost:11434';
const REASONING_MODEL = 'qwen3:14b';
const EMBEDDING_MODEL = 'nomic-embed-text';

// Ollama's runtime context window defaults to a few thousand tokens
// regardless of what a model supports (qwen3:14b supports 40960) and
// silently truncates prompts that exceed it rather than erroring. A batch
// of several noisy OCR events easily clears the default, so every call
// sets this explicitly instead of trusting the default.
const CONTEXT_WINDOW = 16384;

type GenerateOptions = {
    prompt: string;
    model?: string;
    jsonSchema?: object | null;
    think?: boolean;
};

type GenerateBody = {
    model: string;
    prompt: string;
    stream: boolean;
    think: boolean;
    options: { num_ctx: number };
    format?: object;
};

// fetch() rejects with a generic "fetch failed" TypeError when nothing is
// listening on the port at all (Ollama not installed/not running). That's
// indistinguishable from any other network hiccup unless we catch it here
// and say what's actually going on, since callers just surface err.message
// straight to the user.
async function post(path: string, body: unknown): Promise<Response> {
    try {
        return await fetch(`${BASE_URL}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } catch (err) {
        logger.error(`[ollama] request to ${path} failed:`, err);
        throw new Error("Ollama isn't running. Start it, then try again.");
    }
}

/**
 * `think` controls qwen3's hybrid reasoning mode. For structured
 * extraction, thinking tokens compete with the actual JSON output for a
 * limited prediction budget and can truncate it to nothing; callers doing
 * extraction should pass `think: false`. Open-ended query answering keeps
 * it on by default. It's what caught an identity-ambiguity case correctly
 * during the Swift V0's eval.
 *
 * `jsonSchema`, when provided, is passed as Ollama's `format` field
 * verbatim. The bare string "json" only constrains output to *some* valid
 * JSON value, not a specific shape: asked for an array of facts, a model
 * will emit a single fact object and stop, since that's already valid
 * JSON. A real schema (e.g. {type:"array", items:{...}}) forces the
 * actual shape at the grammar level. This was the fix that mattered most
 * in the Swift V0's eval.
 */
async function generate({ prompt, model = REASONING_MODEL, jsonSchema = null, think = true }: GenerateOptions): Promise<string> {
    const body: GenerateBody = {
        model,
        prompt,
        stream: false,
        think,
        options: { num_ctx: CONTEXT_WINDOW }
    };
    if (jsonSchema) {
        body.format = jsonSchema;
    }

    const response = await post('/api/generate', body);
    if (!response.ok) {
        throw new Error(`Ollama HTTP error: ${response.status}`);
    }
    const data: unknown = await response.json();
    if (typeof (data as { response?: unknown }).response !== 'string') {
        throw new Error(`Ollama returned an unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return (data as { response: string }).response;
}

async function embed(text: string, model: string = EMBEDDING_MODEL): Promise<number[]> {
    const response = await post('/api/embeddings', { model, prompt: text });
    if (!response.ok) {
        throw new Error(`Ollama HTTP error: ${response.status}`);
    }
    const data: unknown = await response.json();
    if (!Array.isArray((data as { embedding?: unknown }).embedding)) {
        throw new Error(`Ollama returned an unexpected embedding response: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return (data as { embedding: number[] }).embedding;
}

export { generate, embed, REASONING_MODEL, EMBEDDING_MODEL };
