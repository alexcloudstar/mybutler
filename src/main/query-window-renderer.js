const { ipcRenderer } = require('electron');

const questionInput = document.getElementById('question');
const askButton = document.getElementById('ask');
const answerDiv = document.getElementById('answer');
const statusDiv = document.getElementById('status');

async function ask() {
    const question = questionInput.value.trim();
    if (!question) return;

    askButton.disabled = true;
    statusDiv.textContent = 'Thinking...';
    answerDiv.textContent = '';

    try {
        const result = await ipcRenderer.invoke('run-query', question);
        answerDiv.textContent = result.answer;
        statusDiv.textContent = `retrieval ${result.retrievalMs}ms, total ${result.totalMs}ms`;
    } catch (err) {
        answerDiv.textContent = `Error: ${err.message}`;
        statusDiv.textContent = '';
    } finally {
        askButton.disabled = false;
    }
}

askButton.addEventListener('click', ask);
questionInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') ask();
});
