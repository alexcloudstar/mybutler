# mybutler

**Ask anything, privately. No account, no cloud, no limits.**

mybutler is a local-first AI assistant that lives in your menu bar. It answers through a local model running on your own machine via [Ollama](https://ollama.com), and it never sends a single question anywhere else.

## Demo

[![mybutler demo: asking a question in the Ask window](https://alexcloudstar.github.io/mybutler-website/assets/ask-my-butler-poster.jpg)](https://alexcloudstar.github.io/mybutler-website/assets/ask-my-butler.mp4)

## The problem with every other AI assistant

ChatGPT, Claude's desktop app, Gemini: all of them are somebody else's server. Every question you ask leaves your machine the moment you hit enter. You need an account. You hit rate limits on the free tier. Your data becomes part of a product you don't control.

mybutler works differently.

| | mybutler | ChatGPT / Claude desktop |
|---|---|---|
| Account required | No | Yes |
| Your data leaves your machine | Never | Every message |
| Rate limits | None, it's your hardware | Yes, on free tiers |
| Works offline | Yes, after setup | No |
| Ongoing cost | Free, local compute | Free tier limits, paid plans for more |

## What it does

**Answers privately.** Every question is handled by a model running locally through Ollama. Nothing you type is sent anywhere.

**Remembers what matters.** mybutler builds a memory of facts as you use it, and scores each one by relevance, recency, and how often it actually gets used. The facts that still matter stay easy to find. You never manage this by hand.

**Tells you when it doesn't know.** If the answer isn't in memory, mybutler says so instead of guessing. No invented facts about you, no confident nonsense.

**Stays out of your way.** One click from the menu bar. No tab to hunt for, no app to remember to open.

## How it works

mybutler runs as an Electron menu bar app. When you ask a question, it searches your local memory two ways at once: keyword search (SQLite FTS5) and semantic search (`sqlite-vec`), then merges the results. The relevant facts get compressed into a short, focused summary before a local model (`qwen3:14b` by default) answers, so the model only ever sees what's actually relevant, not your whole memory at once.

## Get started

```
bun install
bun run start
```

You'll need [Ollama](https://ollama.com) running locally, with a reasoning model (`qwen3:14b`) and an embedding model (`nomic-embed-text`) pulled. mybutler opens as a menu bar icon (🎩). Click **Ask** to start.

## What's next

mybutler is provider-agnostic by design. Local is the default. Cloud is always something you turn on, never something that happens without asking.

- **Claude via API**, for anyone who wants to bring their own key.
- **Claude via a local Claude Code process**, so people who already pay for a Claude subscription get frontier-model answers without a second bill.

## Questions

**Is it free?** Yes. It runs on your own hardware with your own local models. No subscription for the core assistant.

**Does it need the internet?** Only once, to install Ollama and pull a model. After that, it works fully offline.

**What models does it support?** Any Ollama-compatible model. `qwen3:14b` and `nomic-embed-text` are the defaults, and both are configurable.

**Is my data really private?** Yes. Nothing you ask, and nothing mybutler remembers, leaves your machine unless you explicitly turn on a cloud provider.
