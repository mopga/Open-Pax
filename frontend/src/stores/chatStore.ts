/**
 * Open-Pax — Chat Store (Zustand)
 * ================================
 * Этап 3: живой Советник.
 * Хранит ленту сообщений советника (включая проактивные сводки из SSE)
 * и активную вкладку плавающей панели.
 */

import { create } from 'zustand';

/** Сообщение в ленте советника */
export interface AdvisorMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Проактивный комментарий советника после хода (SSE advisor_proactive) */
  proactive?: boolean;
  requestId?: string;
}

/** Вкладки плавающей панели */
export type FloatingPanelTab = 'suggestions' | 'advisor';

interface ChatState {
  // Игра, к которой привязана лента (при смене игры стейт сбрасывается)
  gameId: string | null;

  // Живой Советник
  advisorMessages: AdvisorMessage[];
  advisorStreaming: boolean;

  // Активная вкладка плавающей панели
  panelTab: FloatingPanelTab;

  // Actions
  setGameId: (gameId: string | null) => void;
  setPanelTab: (tab: FloatingPanelTab) => void;
  addAdvisorMessage: (msg: AdvisorMessage) => void;
  appendAdvisorToken: (requestId: string, token: string) => void;
  setAdvisorStreaming: (streaming: boolean) => void;
  reset: () => void;
}

const initialState = {
  gameId: null as string | null,
  advisorMessages: [] as AdvisorMessage[],
  advisorStreaming: false,
  panelTab: 'suggestions' as FloatingPanelTab,
};

export const useChatStore = create<ChatState>((set) => ({
  ...initialState,

  // При смене игры сбрасываем ленту советника
  setGameId: (gameId) => set((state) => (
    state.gameId === gameId ? {} : { ...initialState, gameId, panelTab: state.panelTab }
  )),

  setPanelTab: (tab) => set({ panelTab: tab }),

  addAdvisorMessage: (msg) => set((state) => ({
    advisorMessages: [...state.advisorMessages, msg],
  })),

  // Сводка хода может прийти посреди стрима. После загрузки сейва старого ID уже нет.
  appendAdvisorToken: (requestId, token) => set((state) => {
    const index = state.advisorMessages.findIndex(message => message.requestId === requestId);
    if (index < 0) return state;
    const updated = [...state.advisorMessages];
    const message = updated[index];
    updated[index] = { ...message, content: message.content + token };
    return { advisorMessages: updated };
  }),

  setAdvisorStreaming: (streaming) => set({ advisorStreaming: streaming }),

  reset: () => set(initialState),
}));
