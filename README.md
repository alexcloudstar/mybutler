# butler

A local-first personal assistant. Ask it anything, privately — no account, no rate limit, no data leaving your machine. It's built toward remembering what you've seen on screen too, but that layer is currently paused in favor of getting the core ask-anything experience right first.

## Why this exists

ChatGPT has limits. This doesn't. ChatGPT asks you to log in. This doesn't. ChatGPT and Claude's desktop apps are still someone else's server. This is yours: no account, no cloud, no data leaving your computer, works fully offline once Ollama and a model are installed. It's also no context switching — a floating assistant, not a browser tab or a separate app you have to go open.

## Status

**Chat-first phase.** Screen capture (the ambient memory layer) exists in this codebase (`src/main/capture.js` and related files) but is deliberately paused (`CAPTURE_ENABLED = false` in `src/main/index.js`) — not scrapped, just not gating the first thing that ships. The query/chat surface works fully on its own: hybrid retrieval + a local Ollama model, with a strict prompt that makes it say "I don't know" rather than guess when memory has nothing relevant.

## Requirements

- [Ollama](https://ollama.com), running locally, with a reasoning model (`qwen3:14b` by default) and an embedding model (`nomic-embed-text`) pulled
- [Bun](https://bun.sh)

## Install & run

```
bun install
bun run start
```

`butler` runs as a menu bar app (🎩). Click **Ask...** to query it.
