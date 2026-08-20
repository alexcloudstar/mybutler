const { ipcRenderer } = require('electron');

const inputRow = document.getElementById('input-row');
const questionInput = document.getElementById('question');
const askButton = document.getElementById('ask');

const idleState = document.getElementById('idle-state');
const loadingState = document.getElementById('loading-state');
const answerState = document.getElementById('answer-state');

const echoedQuestion = document.getElementById('echoed-question');
const answerText = document.getElementById('answer-text');
const chip = document.getElementById('chip');
const chipIcon = document.getElementById('chip-icon');
const chipLabel = document.getElementById('chip-label');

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

function setState(name) {
    for (const el of [idleState, loadingState, answerState]) {
        el.classList.toggle('active', el.id === `${name}-state`);
    }
}

function classify(result) {
    if (result.answer.trim() === ABSTENTION_ANSWER) return 'empty';
    if (result.retrievedFacts && result.retrievedFacts.length > 0) return 'memory';
    return 'general';
}

function renderChip(kind, factCount) {
    const style = CHIP_STYLES[kind];
    chip.style.background = style.bg;
    chip.style.border = `1px solid ${style.border}`;
    chip.style.color = style.text;
    chipIcon.innerHTML = CHIP_ICONS[kind];
    chipIcon.style.color = kind === 'memory' ? 'var(--accent)' : 'inherit';
    chipLabel.textContent = style.label(factCount);
}

function updateAskEnabled() {
    askButton.disabled = questionInput.value.trim().length === 0;
}

async function ask() {
    const question = questionInput.value.trim();
    if (!question) return;

    askButton.disabled = true;
    setState('loading');

    try {
        const result = await ipcRenderer.invoke('run-query', question);
        echoedQuestion.textContent = `“${question}”`;
        answerText.textContent = result.answer;
        const kind = classify(result);
        renderChip(kind, result.retrievedFacts ? result.retrievedFacts.length : 0);
        setState('answer');
    } catch (err) {
        echoedQuestion.textContent = `“${question}”`;
        answerText.textContent = `Something went wrong: ${err.message}`;
        renderChip('empty', 0);
        setState('answer');
    } finally {
        updateAskEnabled();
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

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.activeElement !== questionInput) window.close();
});
