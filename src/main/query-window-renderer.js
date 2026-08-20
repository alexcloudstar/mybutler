const { ipcRenderer } = require('electron');

const inputRow = document.getElementById('input-row');
const questionInput = document.getElementById('question');
const askButton = document.getElementById('ask');
const thread = document.getElementById('thread');
const idlePlaceholder = document.getElementById('idle-placeholder');
const clearButton = document.getElementById('clear-chat');

const ABSTENTION_ANSWER = "I don't know, I have no record of that.";

const CHIP_ICONS = {
    memory: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><path d="M8 2L2 5v6l6 3 6-3V5L8 2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8 8v5.5M8 8L2.5 5M8 8l5.5-3" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
    general: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.3"/><path d="M8 5v3.5l2.2 1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
    empty: '<svg width="11" height="11" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.3"/><path d="M6 6l4 4M10 6l-4 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>'
};

const CHIP_STYLES = {
    memory: { bg: 'color-mix(in oklch, var(--accent) 14%, transparent)', border: 'color-mix(in oklch, var(--accent) 30%, transparent)', text: 'var(--accent)', label: (n) => `from memory · ${n} fact${n === 1 ? '' : 's'}` },
    general: { bg: 'rgba(255,255,255,0.05)', border: 'rgba(255,255,255,0.09)', text: 'oklch(68% 0.01 60)', label: () => 'general knowledge' },
    empty: { bg: 'rgba(255,255,255,0.035)', border: 'rgba(255,255,255,0.07)', text: 'oklch(58% 0.01 60)', label: () => 'checked memory · nothing found' }
};

// In-memory only: cleared on window close/reload, and by the Clear
// button. Not persisted, and not the same thing as mybutler's actual
// fact memory (see query.js) — this is just the visible chat log.
let conversationHistory = [];
let loadingEl = null;

// isAsking blocks a second submission while one is in flight (Enter
// doesn't check the Ask button's disabled state on its own, so without
// this two requests could run concurrently and clobber the shared
// loadingEl reference — one loading indicator would get orphaned in the
// DOM forever while the other's response rendered). requestGeneration
// invalidates any in-flight request when the user clears the chat, so a
// response that arrives after a clear gets silently discarded instead of
// rendering into what's supposed to be an empty thread.
let isAsking = false;
let requestGeneration = 0;

function classify(result) {
    if (result.answer.trim() === ABSTENTION_ANSWER) return 'empty';
    if (result.retrievedFacts && result.retrievedFacts.length > 0) return 'memory';
    return 'general';
}

function buildChip(kind, factCount) {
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

function appendExchange(question, result) {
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

function showLoading() {
    loadingEl = document.createElement('div');
    loadingEl.className = 'loading-block';
    loadingEl.innerHTML = `
        <div class="loading-label"><div class="dot"></div><span>Thinking&hellip;</span></div>
        <div class="shimmer" style="width: 92%;"></div>
        <div class="shimmer" style="width: 68%; animation-delay: 0.15s;"></div>
    `;
    idlePlaceholder.style.display = 'none';
    thread.appendChild(loadingEl);
    thread.scrollTop = thread.scrollHeight;
}

function clearLoading() {
    if (loadingEl) {
        loadingEl.remove();
        loadingEl = null;
    }
}

function clearChat() {
    requestGeneration++; // invalidate any in-flight request
    isAsking = false;
    conversationHistory = [];
    clearLoading();
    thread.querySelectorAll('.exchange').forEach((el) => el.remove());
    idlePlaceholder.style.display = 'flex';
    updateAskEnabled();
}

function updateAskEnabled() {
    askButton.disabled = isAsking || questionInput.value.trim().length === 0;
}

async function ask() {
    if (isAsking) return;
    const question = questionInput.value.trim();
    if (!question) return;

    const myGeneration = requestGeneration;
    isAsking = true;
    questionInput.value = '';
    updateAskEnabled();
    showLoading();

    try {
        const result = await ipcRenderer.invoke('run-query', question, conversationHistory);
        if (myGeneration !== requestGeneration) return; // chat was cleared while this was in flight
        clearLoading();
        appendExchange(question, result);
        conversationHistory.push({ question, answer: result.answer });
    } catch (err) {
        if (myGeneration !== requestGeneration) return;
        clearLoading();
        appendExchange(question, { answer: `Something went wrong: ${err.message}`, retrievedFacts: [] });
    } finally {
        if (myGeneration === requestGeneration) {
            isAsking = false;
            updateAskEnabled();
        }
    }
}

questionInput.addEventListener('input', updateAskEnabled);
questionInput.addEventListener('focus', () => inputRow.classList.add('is-focused'));
questionInput.addEventListener('blur', () => inputRow.classList.remove('is-focused'));
questionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') ask();
    if (e.key === 'Escape') window.close();
});
askButton.addEventListener('click', ask);
clearButton.addEventListener('click', clearChat);

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.activeElement !== questionInput) window.close();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        clearChat();
    }
});
