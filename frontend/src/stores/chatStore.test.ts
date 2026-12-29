import { describe, expect, it, vi } from 'vitest';
import { useChatStore } from './chatStore';

// Тестируем состояние без React-обвязки и DOM.
vi.mock('zustand', async () => ({ create: (await import('zustand/vanilla')).createStore }));

describe('Ответы советника', () => {
  it('пишет в нужную реплику при одновременной сводке и игнорирует старый поток после загрузки', () => {
    const store = useChatStore.getState();
    store.reset();
    store.addAdvisorMessage({ role: 'assistant', content: '', requestId: 'old' });
    store.addAdvisorMessage({ role: 'assistant', content: 'Сводка', proactive: true });
    store.appendAdvisorToken('old', 'Ответ');
    expect(useChatStore.getState().advisorMessages.map(m => m.content)).toEqual(['Ответ', 'Сводка']);
    store.reset();
    store.addAdvisorMessage({ role: 'assistant', content: 'Новый', requestId: 'new' });
    store.appendAdvisorToken('old', 'Старый');
    expect(useChatStore.getState().advisorMessages[0].content).toBe('Новый');
    store.reset();
  });
});
