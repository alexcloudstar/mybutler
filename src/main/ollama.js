const BASE_URL = 'http://localhost:11434';
const REASONING_MODEL = 'qwen3:14b';
const EMBEDDING_MODEL = 'nomic-embed-text';

// Ollama's runtime context window defaults to a few thousand tokens
// regardless of what a model supports (qwen3:14b supports 40960) and
// silently truncates prompts that exceed it rather than erroring. A batch
// of several noisy OCR events easily clears the default, so every call
// sets this explicitly instead of trusting the default.
const CONTEXT_WINDOW = 16384;

/**
 * `think` controls qwen3's hybrid reasoning mode. For structured
 * extraction, thinking tokens compete with the actual JSON output for a
 * limited prediction budget and can truncate it to nothing; callers doing
 * extraction should pass `think: false`. Open-ended query answering keeps
 * it on by default — it's what caught an identity-ambiguity case correctly
 * during the Swift V0's eval.
 *
 * `jsonSchema`, when provided, is passed as Ollama's `format` field
 * verbatim. The bare string "json" only constrains output to *some* valid
 * JSON value, not a specific shape — asked for an array of facts, a model
 * will emit a single fact object and stop, since that's already valid
 * JSON. A real schema (e.g. {type:"array", items:{...}}) forces the
 * actual shape at the grammar level. This was the fix that mattered most
 * in the Swift V0's eval.
 */
async function generate({ prompt, model = REASONING_MODEL, jsonSchema = null, think = true }) {
    const body = {
        model,
        prompt,
        stream: false,
        think,
        options: { num_ctx: CONTEXT_WINDOW }
    };
    if (jsonSchema) {
        body.format = jsonSchema;
    }

    const response = await fetch(`${BASE_URL}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (!response.ok) {
        throw new Error(`Ollama HTTP error: ${response.status}`);
    }
    const data = await response.json();
    if (typeof data.response !== 'string') {
        throw new Error(`Ollama returned an unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return data.response;
}

async function embed(text, model = EMBEDDING_MODEL) {
    const response = await fetch(`${BASE_URL}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: text })
    });
    if (!response.ok) {
        throw new Error(`Ollama HTTP error: ${response.status}`);
    }
    const data = await response.json();
    if (!Array.isArray(data.embedding)) {
        throw new Error(`Ollama returned an unexpected embedding response: ${JSON.stringify(data).slice(0, 200)}`);
    }
    return data.embedding;
}

module.exports = { generate, embed, REASONING_MODEL, EMBEDDING_MODEL };
