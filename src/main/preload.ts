import { contextBridge, ipcRenderer } from 'electron';
import type { ConversationTurn, QueryResult } from './types';

contextBridge.exposeInMainWorld('butler', {
    runQuery: (question: string, history: ConversationTurn[]): Promise<QueryResult> =>
        ipcRenderer.invoke('run-query', question, history)
});
