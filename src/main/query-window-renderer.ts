const inputRow = document.getElementById('input-row') as HTMLDivElement;
const questionInput = document.getElementById('question') as HTMLInputElement;
const askButton = document.getElementById('ask') as HTMLButtonElement;
const thread = document.getElementById('thread') as HTMLDivElement;
const idlePlaceholder = document.getElementById('idle-placeholder') as HTMLDivElement;
const clearButton = document.getElementById('clear-chat') as HTMLButtonElement;

type ChipKind = 'memory' | 'general' | 'empty';

type ConversationTurn = { question: string; answer: string };

type QueryResult = { answer: string; retrievedFacts: string[]; abstained: boolean };

interface Window {
    butler: {
        runQuery(question: string, history: ConversationTurn[]): Promise<QueryResult>;
    };
}

const CHIP_ICONS: Record<ChipKind, string> = {
    memory: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><path d="M8 2L2 5v6l6 3 6-3V5L8 2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 8v5.5M8 8L2.5 5M8 8l5.5-3" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    general: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.3"/><path d="M8 5v3.5l2.2 1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    empty: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.3"/><path d="M6 6l4 4M10 6l-4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
};

type ChipStyle = { bg: string; border: string; text: string; label: (n: number) => string };

const CHIP_STYLES: Record<ChipKind, ChipStyle> = {
    memory: { bg: 'color-mix(in oklch, var(--accent) 14%, transparent)', border: 'color-mix(in oklch, var(--accent) 30%, transparent)', text: 'var(--accent)', label: (n: number) => `from memory · ${n} fact${n === 1 ? '' : 's'}` },
    general: { bg: 'rgba(255,255,255,0.05)', border: 'rgba(255,255,255,0.09)', text: 'oklch(68% 0.01 60)', label: () => 'general knowledge' },
    empty: { bg: 'rgba(255,255,255,0.035)', border: 'rgba(255,255,255,0.07)', text: 'oklch(58% 0.01 60)', label: () => 'checked memory · nothing found' }
};

// In-memory only: cleared on window close/reload, and by the Clear
// button. Not persisted, and not the same thing as mybutler's actual
// fact memory (see query.js): this is just the visible chat log.
let conversationHistory: ConversationTurn[] = [];
let loadingEl: HTMLDivElement | null = null;
let queuedEl: HTMLDivElement | null = null;

// isAsking tracks whether a request is in flight, but no longer blocks
// new submissions: those get pushed onto pendingQuestions instead and
// auto-sent, one at a time, as each prior answer comes back. Still only
// one request runs at a time (runAsk isn't reentrant while isAsking is
// true) so the shared loadingEl reference is never fought over by two
// in-flight requests. requestGeneration invalidates any in-flight or
// queued request when the user clears the chat, so nothing queued
// before a clear gets silently sent into what's supposed to be an empty
// thread.
let isAsking = false;
let requestGeneration = 0;
const pendingQuestions: string[] = [];

function classify(result: QueryResult): ChipKind {
    if (result.abstained) return 'empty';
    if (result.retrievedFacts && result.retrievedFacts.length > 0) return 'memory';
    return 'general';
}

function buildChip(kind: ChipKind, factCount: number): HTMLDivElement {
    const style = CHIP_STYLES[kind];
    const chip = document.createElement('div');
    chip.className = 'chip';
    chip.style.background = style.bg;
    chip.style.border = `1px solid ${style.border}`;
    chip.style.color = style.text;
    const icon = document.createElement('span');
    icon.innerHTML = CHIP_ICONS[kind];
    icon.style.color = kind === 'memory' ? 'var(--accent)' : 'inherit';
    const label = document.createElement('span');
    label.textContent = style.label(factCount);
    chip.append(icon, label);
    return chip;
}

function appendExchange(question: string, result: QueryResult): void {
    idlePlaceholder.style.display = 'none';

    const exchange = document.createElement('div');
    exchange.className = 'exchange';

    const echoed = document.createElement('div');
    echoed.className = 'echoed-question';
    echoed.textContent = `“${question}”`;

    const answerText = document.createElement('div');
    answerText.className = 'answer-text';
    answerText.textContent = result.answer;

    const kind = classify(result);
    const chip = buildChip(kind, result.retrievedFacts ? result.retrievedFacts.length : 0);

    exchange.append(echoed, answerText, chip);
    thread.appendChild(exchange);
    thread.scrollTop = thread.scrollHeight;
}

function showLoading(question: string): void {
    loadingEl = document.createElement('div');
    loadingEl.className = 'loading-block';

    const echoed = document.createElement('div');
    echoed.className = 'echoed-question';
    echoed.textContent = `“${question}”`;
    loadingEl.appendChild(echoed);

    const rest = document.createElement('div');
    rest.innerHTML = `
        <div class="loading-label"><div class="dot"></div><span>Thinking&hellip;</span></div>
        <div class="shimmer" style="width: 92%;"></div>
        <div class="shimmer" style="width: 68%; animation-delay: 0.15s;"></div>
    `;
    loadingEl.append(...rest.childNodes);

    idlePlaceholder.style.display = 'none';
    thread.appendChild(loadingEl);
    thread.scrollTop = thread.scrollHeight;
}

function clearLoading(): void {
    if (loadingEl) {
        loadingEl.remove();
        loadingEl = null;
    }
}

function renderQueue(): void {
    if (queuedEl) {
        queuedEl.remove();
        queuedEl = null;
    }
    if (pendingQuestions.length === 0) return;

    queuedEl = document.createElement('div');
    queuedEl.className = 'queued-list';
    for (const question of pendingQuestions) {
        const item = document.createElement('div');
        item.className = 'queued-item';
        item.textContent = `Queued: “${question}”`;
        queuedEl.appendChild(item);
    }
    thread.appendChild(queuedEl);
    thread.scrollTop = thread.scrollHeight;
}

function clearChat(): void {
    requestGeneration++; // invalidate any in-flight or queued request
    isAsking = false;
    pendingQuestions.length = 0;
    conversationHistory = [];
    clearLoading();
    renderQueue();
    thread.querySelectorAll('.exchange').forEach((el) => el.remove());
    idlePlaceholder.style.display = 'flex';
    updateAskEnabled();
}

function updateAskEnabled(): void {
    askButton.disabled = questionInput.value.trim().length === 0;
}

async function runAsk(question: string): Promise<void> {
    const myGeneration = requestGeneration;
    isAsking = true;
    showLoading(question);

    try {
        const result = await window.butler.runQuery(question, conversationHistory);
        if (myGeneration !== requestGeneration) return; // chat was cleared while this was in flight
        clearLoading();
        appendExchange(question, result);
        conversationHistory.push({ question, answer: result.answer });
    } catch (err) {
        if (myGeneration !== requestGeneration) return;
        clearLoading();
        const message = err instanceof Error ? err.message : String(err);
        // Ollama down is common enough (not installed, forgot to start it)
        // that it gets its own clean message instead of the generic
        // "Something went wrong" wrapper. See ollama.ts's post() helper.
        const answer = message.includes("Ollama isn't running") ? "Ollama isn't running. Start it, then try again." : `Something went wrong: ${message}`;
        appendExchange(question, { answer, retrievedFacts: [], abstained: false });
    } finally {
        if (myGeneration === requestGeneration) {
            isAsking = false;
            const next = pendingQuestions.shift();
            if (next !== undefined) {
                renderQueue();
                runAsk(next);
            }
        }
    }
}

function ask(): void {
    const question = questionInput.value.trim();
    if (!question) return;
    questionInput.value = '';
    updateAskEnabled();

    if (isAsking) {
        pendingQuestions.push(question);
        renderQueue();
        return;
    }
    runAsk(question);
}

questionInput.addEventListener('input', updateAskEnabled);
questionInput.addEventListener('focus', () => inputRow.classList.add('is-focused'));
questionInput.addEventListener('blur', () => inputRow.classList.remove('is-focused'));
questionInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') ask();
    if (e.key === 'Escape') window.close();
});
askButton.addEventListener('click', ask);
clearButton.addEventListener('click', clearChat);

document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape' && document.activeElement !== questionInput) window.close();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        clearChat();
    }
});
