/**
 * Open-Pax — Main App (Redesign)
 * ==============================
 */

import React, { useEffect, useRef, useState } from 'react';
import { MapboxMapView } from './components/Map/MapboxMapView';
import { TemplateSelector } from './components/Game/TemplateSelector';
import { CountrySelector } from './components/Game/CountrySelector';
import { AdvisorChat } from './components/Game/AdvisorChat';
import { DiplomacyPanel } from './components/Game/DiplomacyPanel';
import { Landing } from './components/Game/Landing';
import { SaveGameModal } from './components/Game/SaveGameModal';
import { HudBar } from './components/Game/HudBar';
import { InstructionsEditor } from './components/Game/InstructionsEditor';
import { GameLoader } from './components/Game/GameLoader';
import { Fab } from './components/Game/Fab';
import {
  gameApi, worldApi, savesApi, settingsApi, usageApi,
  type GameUsage, type LLMSettingsView, type SaveSummary,
} from './services/api';
import { LLMSettingsModal } from './components/Settings/LLMSettingsModal';
import type { Game, Region, Polity } from './types';
import { useGameStore, useUIStore, useActionsStore, useChatStore } from './stores';
import { useSSE } from './services/sse';
import { renderMarkdown } from './utils/inlineMarkdown';

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

// Вспомогательная функция: форматирование диапазона дат
const formatDateRange = (start: string, end: string): string => {
  try {
    const startDate = new Date(start);
    const endDate = new Date(end);

    const months = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];

    const startStr = `${startDate.getUTCDate()} ${months[startDate.getUTCMonth()]} ${startDate.getUTCFullYear()}`;
    const endStr = `${endDate.getUTCDate()} ${months[endDate.getUTCMonth()]} ${endDate.getUTCFullYear()}`;

    return `${startStr} — ${endStr}`;
  } catch {
    return `${start} — ${end}`;
  }
};

function App() {
  // Stores
  const {
    currentGame, currentWorld, selectedRegion, history, pendingActions, changedRegions,
    selectedCountry,
    setCurrentGame, setCurrentWorld, setSelectedRegion, setHistory, addHistory,
    addPendingAction, removePendingAction, clearPendingActions,
    setChangedRegions, clearChangedRegions, setSelectedCountry,
  } = useGameStore();

  const {
    currentView, loading, showJumpMenu,
    showPromptEditor,
    showActions, actionsMaximized, actionsSize, isResizing,
    selectedTemplate,
    setCurrentView, setLoading, setShowJumpMenu,
    setShowPromptEditor,
    setShowActions, setActionsMaximized, setActionsSize, setIsResizing,
    setSelectedTemplate,
  } = useUIStore();

  const {
    suggestions, newActionText,
    setSuggestions, setNewActionText,
  } = useActionsStore();

  // Этап 3: живой Советник (вкладки плавающей панели)
  const panelTab = useChatStore(s => s.panelTab);
  const setPanelTab = useChatStore(s => s.setPanelTab);

  const currentGameId = currentGame?.id || null;
  const branch = useRef(0);

  // Модель ИИ: свой ключ / подписка / локальная модель + расход токенов
  const [llmView, setLlmView] = useState<LLMSettingsView | null>(null);
  const [settingsModal, setSettingsModal] = useState<null | { onboarding: boolean; then?: () => void }>(null);
  const [gameUsage, setGameUsage] = useState<GameUsage | null>(null);

  useEffect(() => {
    settingsApi.getLLM().then(setLlmView).catch(e => console.warn('[LLM] настройки недоступны:', e));
  }, []);

  /** Новая игра без подключённой модели — сначала окно настроек */
  const requireModel = (next: () => void) => {
    if (llmView && !llmView.configured) {
      setSettingsModal({ onboarding: true, then: next });
    } else {
      next();
    }
  };

  // Расход по игре: при смене игры/хода и периодически (подсказки и советник тоже тратят токены)
  const refreshUsage = () => {
    if (!currentGameId) return;
    usageApi.game(currentGameId).then(setGameUsage).catch(() => { /* индикатор не критичен */ });
  };
  useEffect(() => {
    setGameUsage(null);
    if (!currentGameId || currentView !== 'game') return;
    refreshUsage();
    const timer = window.setInterval(refreshUsage, 10_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentGameId, currentView, currentGame?.currentTurn]);

  /**
   * Накладывает изменения регионов на карту и подсвечивает изменившиеся.
   * Читает мир из стора напрямую: вызывается из SSE-колбэков, где
   * замыкание на currentWorld было бы устаревшим.
   */
  const applyRegionChanges = (changes: (Partial<Region> & { id: string })[], highlight = true) => {
    const world = useGameStore.getState().currentWorld;
    if (!world || changes.length === 0) return;
    const regions = { ...world.regions };
    const changed: string[] = [];
    // Объекты (батальоны, столицы) обновляют карту, но регион не подсвечивают
    let objectsChanged = false;
    const objectIds = (r?: Partial<Region>) => (r?.objects || []).map(o => o.id).join(',');
    for (const c of changes) {
      const old = regions[c.id];
      if (!old || old.owner !== c.owner || old.color !== c.color || old.name !== c.name) changed.push(c.id);
      else if (c.objects && objectIds(old) !== objectIds(c)) objectsChanged = true;
      regions[c.id] = { ...old, ...c } as Region;
    }
    if (changed.length === 0 && !objectsChanged) return;
    setCurrentWorld({ ...world, regions });
    if (highlight) {
      setChangedRegions(changed);
      setTimeout(() => clearChangedRegions(), 3000);
    }
  };

  /** Обновить реестр государств (переименования, новые государства) */
  const applyPolityChanges = (changes: Polity[], replace = false) => {
    const world = useGameStore.getState().currentWorld;
    if (!world || (changes.length === 0 && !replace)) return;
    const polities = replace ? {} as Record<string, Polity> : { ...(world.polities || {}) };
    for (const p of changes) polities[p.id] = p;
    setCurrentWorld({ ...world, polities });
  };

  /** Полная сверка игры и карты с сервером — после хода и отката */
  const syncGameFromServer = async (gameId: string, highlight = true) => {
    const requestBranch = branch.current;
    const updatedGame = await gameApi.get(gameId);
    if (requestBranch !== branch.current) return updatedGame;
    setCurrentGame(prev => (prev ? {
      ...prev,
      currentTurn: updatedGame.currentTurn,
      currentDate: updatedGame.currentDate,
      players: updatedGame.players,
    } : updatedGame));
    applyRegionChanges(Object.values(updatedGame.world?.regions || {}), highlight);
    applyPolityChanges(Object.values(updatedGame.world?.polities || {}), true);
    return updatedGame;
  };

  // Refs (not in store - DOM refs)
  const actionsRef = useRef<HTMLDivElement>(null);
  const historyEndRef = useRef<HTMLDivElement>(null);

  // Прокрутка истории вниз
  useEffect(() => {
    historyEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [history]);

  // Resize handler for actions panel
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizing || !actionsRef.current) return;
      const rect = actionsRef.current.getBoundingClientRect();
      const newWidth = Math.max(300, Math.min(800, e.clientX - rect.left));
      const newHeight = Math.max(300, Math.min(700, window.innerHeight - rect.top - 20));
      setActionsSize({ width: newWidth, height: newHeight });
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    if (isResizing) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing, setActionsSize, setIsResizing]);

  // Time-skip handler (Phase 4)
  const handleTimeSkip = async (days: number) => {
    if (!currentGame || loading) return;

    const requestBranch = branch.current;
    setLoading(true);
    setTurnError('');
    let committed = false;

    try {
      const draftActions = pendingActions.map(action => action.text);
      const result = await gameApi.timeSkip(currentGame.id, days, draftActions);

      if (requestBranch !== branch.current) return;
      committed = true;
      if (result.type === 'actions_processed') {
        const turnActions = result.actions || [];
        const turnResult = turnActions.find(action => action.result)?.result;
        if (turnResult) {
          addHistory({
            turn: turnResult.turn,
            action: turnActions.map(action => action.text).join('\n'),
            result: turnResult.narration,
            events: turnResult.events,
            timelineEvents: turnResult.timelineEvents,
            periodStart: turnResult.periodStart,
            periodEnd: turnResult.periodEnd,
          });
        }

        const lastAction = result.actions?.[result.actions.length - 1];
        if (lastAction?.result) {
          setCurrentGame(prev => prev ? {
            ...prev,
            currentTurn: (lastAction.result as any).turn + 1,
            currentDate: (lastAction.result as any).periodEnd,
          } : prev);
        }
      } else if (result.type === 'world_simulated' && result.result) {
        const turnResult = result.result;
        addHistory({
          turn: turnResult.turn,
          action: '⏭️ Автономный ход мира',
          result: turnResult.narration,
          events: turnResult.events,
          timelineEvents: turnResult.timelineEvents,
          periodStart: turnResult.periodStart,
          periodEnd: turnResult.periodEnd,
        });

        setCurrentGame(prev => prev ? {
          ...prev,
          currentTurn: turnResult.turn + 1,
          currentDate: turnResult.periodEnd,
        } : prev);
      }
      clearPendingActions();
      setSuggestions([]);
      setLiveTimelineEvents([]);
      // Итоговая сверка карты: события уже перекрасили регионы по SSE,
      // здесь доезжают worldChanges конца хода и всё, что SSE мог пропустить
      await syncGameFromServer(currentGame.id);
    } catch (e) {
      console.error('Time-skip failed:', e);
      if (requestBranch !== branch.current) return;
      // При потере HTTP-ответа ход мог уже сохраниться. Сначала сверяемся с БД.
      try {
        const updated = await syncGameFromServer(currentGame.id, false);
        if (requestBranch !== branch.current) return;
        if (updated.currentTurn > currentGame.currentTurn) {
          if (!committed) setHistory(updated.history ?? []);
          clearPendingActions();
          setSuggestions([]);
          return;
        }
      } catch {
        if (requestBranch !== branch.current) return;
        alert(committed
          ? 'Ход сохранён, но обновить карту не удалось. Откройте игру заново.'
          : 'Связь прервалась. Перед повтором проверьте номер хода в меню игр.');
        return;
      }
      setTurnError(e instanceof Error ? e.message : 'Неизвестная ошибка симуляции');
    } finally {
      if (requestBranch === branch.current) {
        setLiveTimelineEvents([]);
        setIsProcessingTurn(false);
        setTurnProgress('');
        setLoading(false);
      }
    }
  };

  // Этап 2: Rewind — откат на ход назад
  const handleRewind = async () => {
    if (!currentGame || loading) return;
    if (!window.confirm('Откатить последний ход? Мир вернётся к предыдущему состоянию.')) return;

    const requestBranch = branch.current;
    setLoading(true);
    try {
      await gameApi.rewind(currentGame.id);
      const updatedGame = await gameApi.get(currentGame.id);
      if (requestBranch !== branch.current) return;
      enterGame(updatedGame);
    } catch (e) {
      if (requestBranch !== branch.current) return;
      console.error('Rewind failed:', e);
      alert(e instanceof Error ? e.message : 'Не удалось откатить ход.');
    }

    setLoading(false);
  };

  // Этап 2: Intervene — прервать применение оставшихся событий пачки
  const handleIntervene = async () => {
    if (!currentGame) return;
    try {
      await gameApi.intervene(currentGame.id);
      setTurnProgress('⏸ Intervene: останавливаем после текущего события…');
    } catch (e) {
      console.error('Intervene failed:', e);
    }
  };

  // Выбрать страну
  const handleCountryChange = (regionId: string) => {
    setSelectedRegion(regionId);
  };

  const refreshSuggestions = async () => {
    if (!currentGame) return;
    const requestBranch = branch.current;
    try {
      const data = await gameApi.getSuggestions(currentGame.id);
      if (requestBranch === branch.current && useGameStore.getState().currentGame?.currentTurn === currentGame.currentTurn) {
        setSuggestions(data.suggestions || []);
      }
    } catch (e) { console.error(e); }
  };

  // Этап 6: открытие панели управления (FAB)
  const openActionsPanel = () => {
    setShowChats(false);
    setShowActions(true);
    if (suggestions.length === 0) void refreshSuggestions();
  };

  const handleEnhanceAction = async () => {
    const text = newActionText.trim();
    if (!currentGame || !text || enhancingAction) return;
    const requestBranch = branch.current;
    setEnhancingAction(true);
    setActionError('');
    try {
      const result = await gameApi.enhanceAction(currentGame.id, text);
      if (requestBranch === branch.current && useActionsStore.getState().newActionText.trim() === text) {
        setNewActionText(result.text);
      }
    } catch (e) {
      if (requestBranch === branch.current) setActionError(e instanceof Error ? e.message : 'Не удалось улучшить действие');
    } finally {
      if (requestBranch === branch.current) setEnhancingAction(false);
    }
  };

  const handleVoiceInput = () => {
    if (listening) {
      speechRef.current?.stop();
      return;
    }
    // Известный DOM-браузер с необязательным prefixed API; внешние данные здесь не читаются.
    const speechWindow = window as Window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setActionError('Голосовой ввод не поддерживается этим браузером. Введите приказ текстом.');
      return;
    }

    const recognition = new Recognition();
    const initialText = newActionText.trim();
    recognition.lang = 'ru-RU';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = event => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += `${event.results[i][0]?.transcript ?? ''} `;
      }
      setNewActionText(`${initialText} ${transcript.trim()}`.trim());
    };
    recognition.onerror = () => {
      setActionError('Не удалось распознать речь. Введите приказ текстом.');
      setListening(false);
    };
    recognition.onend = () => {
      setListening(false);
      speechRef.current = null;
    };
    speechRef.current = recognition;
    setActionError('');
    try {
      recognition.start();
      setListening(true);
    } catch {
      speechRef.current = null;
      setActionError('Браузер не разрешил доступ к микрофону.');
    }
  };

  const resetBranch = () => {
    branch.current++;
    const speech = speechRef.current;
    if (speech) {
      speech.onresult = speech.onend = speech.onerror = null;
      speech.stop();
      speechRef.current = null;
    }
    setListening(false);
    setEnhancingAction(false);
    setActionError('');
    useActionsStore.getState().reset();
    useChatStore.getState().reset();
    clearPendingActions();
    clearChangedRegions();
    setLiveTimelineEvents([]);
    setIsProcessingTurn(false);
    setTurnProgress('');
    setTurnError('');
    setShowJumpMenu(false);
    setShowActions(false);
    setShowChats(false);
    setShowPromptEditor(false);
    setShowSaveModal(false);
  };

  const leaveGame = () => {
    resetBranch();
    useGameStore.getState().reset();
    setLoading(false);
    setCurrentView('menu');
  };

  const enterGame = (game: Game) => {
    resetBranch();
    useChatStore.getState().setGameId(game.id);
    setCurrentGame(game);
    setCurrentWorld(game.world);
    const regionId = game.players?.[0]?.regionId;
    if (regionId) {
      setSelectedRegion(regionId);
      const code = game.players?.[0]?.polityId || game.world.regions[regionId]?.owner || String(regionId).split('_').pop();
      if (code) setSelectedCountry(code);
    }
    setHistory(game.history ?? []);
    setCurrentView('game');
  };

  const handleResumeGame = async (gameId: string) => {
    setLoading(true);
    try {
      enterGame(await gameApi.get(gameId));
    } catch (e) {
      console.error('[Game] Failed to resume campaign:', e);
      alert(e instanceof Error ? e.message : 'Ошибка загрузки игры');
    } finally {
      setLoading(false);
    }
  };

  // Загрузка ручного сейва поверх текущего состояния той же кампании
  const handleResumeSave = async (save: SaveSummary) => {
    setLoading(true);
    try {
      const requestBranch = branch.current;
      await gameApi.loadSave(save.id);
      const game = await gameApi.get(save.game_id);
      if (requestBranch === branch.current) enterGame(game);
    } catch (e) {
      console.error('[Save] Failed to resume save:', e);
      alert(e instanceof Error ? e.message : 'Ошибка загрузки сохранения');
    } finally {
      setLoading(false);
    }
  };

  // Рендер главного меню — Этап 6: лендинг в духе pax_home
  const renderMenu = () => (
    <Landing
      onNewGame={() => requireModel(() => setCurrentView('select-template'))}
      llmView={llmView}
      onOpenSettings={() => setSettingsModal({ onboarding: false })}
      onResumeGame={handleResumeGame}
      onResumeSave={handleResumeSave}
    />
  );

  // Format date for display
  const formatDate = (dateStr: string): string => {
    const months = [
      'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
      'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'
    ];
    const date = new Date(dateStr);
    return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
  };

  // SSE real-time updates
  const [isProcessingTurn, setIsProcessingTurn] = useState(false);
  const [turnProgress, setTurnProgress] = useState<string>('');
  const [turnError, setTurnError] = useState('');
  const [liveTimelineEvents, setLiveTimelineEvents] = useState<Array<{
    headline: string;
    description?: string;
    date?: string;
    kind?: 'reaction' | 'independent' | 'world';
  }>>([]);
  // Этап 2: сложность новой игры
  const [difficulty, setDifficulty] = useState<string>('normal');

  // Дипломатические чаты и ручное сохранение
  const [showChats, setShowChats] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [enhancingAction, setEnhancingAction] = useState(false);
  const [actionError, setActionError] = useState('');
  const [listening, setListening] = useState(false);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => () => {
    if (speechRef.current) {
      speechRef.current.onend = null;
      speechRef.current.stop();
    }
  }, []);

  useSSE(currentGame?.id || null, {
    onTurnStart: (data) => {
      console.log('[SSE] Turn started:', data);
      setIsProcessingTurn(true);
      setTurnProgress('Обработка хода...');
      setLiveTimelineEvents([]);
    },
    onLLMProgress: (data) => {
      setTurnProgress(`Модель генерирует… ${data.chars} зн.`);
    },
    onJumpEvent: (data) => {
      setTurnProgress(`Событие ${data.index + 1}/${data.total}: ${data.event?.headline || ''}`);
      // Карта меняется прямо по ходу событий, а не только после хода
      if (data.changedRegions?.length) {
        applyRegionChanges(data.changedRegions as (Partial<Region> & { id: string })[]);
      }
      if (data.changedPolities?.length) applyPolityChanges(data.changedPolities as Polity[]);
      if (data.event?.headline) {
        setLiveTimelineEvents(events => [...events, data.event]);
      }
    },
    onActionVoided: (data) => {
      setTurnProgress(`⊘ Действие отклонено: ${data.reason || data.action}`);
      setLiveTimelineEvents(events => [...events, {
        headline: `⊘ Отклонено: ${data.action}`,
        description: data.reason,
        kind: 'reaction',
      }]);
    },
    // Этап 3: проактивный комментарий советника после хода — в ленту с пометкой
    onAdvisorProactive: (data) => {
      if (data?.content) {
        useChatStore.getState().addAdvisorMessage({
          role: 'assistant',
          content: data.content,
          proactive: true,
        });
      }
    },
    onTurnComplete: (data) => {
      console.log('[SSE] Turn complete:', data);
      setIsProcessingTurn(false);
      setTurnProgress('');

      // HTTP-ответ хода содержит полный список приказов, интервал и карточки
      // событий; историю добавляет только он. SSE отвечает за live-прогресс
      // и синхронизацию состояния, иначе один ход появлялся дважды.
      if (data) {
        if (data.newTurn && data.newDate) {
          setCurrentGame(prev => prev ? {
            ...prev,
            currentTurn: data.newTurn,
            currentDate: data.newDate,
          } : prev);
        }
      }
    },
    onConnected: () => {
      console.log('[SSE] Connected to game events');
    },
    onError: (error) => {
      console.error('[SSE] Error:', error);
      setIsProcessingTurn(false);
      setTurnProgress('');
    },
  });

  const renderGame = () => {
    if (!currentWorld) return null;

    const regions: Region[] = Object.values(currentWorld.regions);
    const currentRegion = regions.find(r => r.id === selectedRegion);

    // Полития игрока (owner = polityId; из players.polityId, либо выводим из домашнего региона)
    const playerPolityId = currentGame?.players?.[0]?.polityId
      ?? regions.find(r => r.id === currentGame?.players?.[0]?.regionId)?.owner
      ?? 'player';

    return (
      <div className="game-wrapper">
        {/* Этап 6: HUD-бар в духе оригинала (дата, rewind, панель «Таймлайн») */}
        <HudBar
          worldName={currentWorld?.name || ''}
          turn={currentGame?.currentTurn || 1}
          dateISO={currentGame?.currentDate || '1951-01-01'}
          loading={loading}
          onBack={leaveGame}
          onRewind={handleRewind}
          onTimeSkip={handleTimeSkip}
          timelineOpen={showJumpMenu}
          onTimelineOpenChange={setShowJumpMenu}
          usage={gameUsage}
          onOpenSettings={() => setSettingsModal({ onboarding: false })}
        />

        <div className="game-container">
          {/* Этап 2: баннер прогресса хода + Intervene */}
          {isProcessingTurn && (
            <div className="turn-progress-banner">
              <span className="turn-progress-text">{turnProgress || 'Обработка хода...'}</span>
              <button
                className="btn-intervene"
                onClick={handleIntervene}
                title="Прервать симуляцию после текущего события (остальные события пачки будут отменены)"
              >
                ⏸ Intervene
              </button>
            </div>
          )}
          {turnError && !isProcessingTurn && (
            <div className="turn-error-banner" role="alert">
              <span className="turn-error-text">
                <strong>Ход не выполнен.</strong> {turnError} Приказы сохранены.
              </span>
              <button type="button" className="turn-error-retry" onClick={() => setShowJumpMenu(true)}>
                Выбрать период и повторить
              </button>
              <button type="button" className="btn-close" onClick={() => setTurnError('')} aria-label="Закрыть ошибку">×</button>
            </div>
          )}
          {liveTimelineEvents.length > 0 && (
            <div className="live-event-sequence" aria-live="polite">
              {liveTimelineEvents.map((event, index) => (
                <div key={`${event.date || 'live'}-${index}`} className={`history-event-card ${event.kind || 'world'}`}>
                  <div className="history-event-card-meta">
                    <span>{event.kind === 'reaction' ? 'Реакция' : event.kind === 'independent' ? 'Событие мира' : 'Событие'}</span>
                    {event.date && <time>{event.date}</time>}
                  </div>
                  <div className="history-event-card-title">{event.headline}</div>
                  {event.description && <div className="history-event-card-description">{renderMarkdown(event.description)}</div>}
                </div>
              ))}
            </div>
          )}
          {/* Карта слева */}
          <div className="game-map">
            <MapboxMapView
              regions={regions}
              selectedRegionId={selectedRegion || undefined}
              onRegionClick={handleCountryChange}
              changedRegionIds={changedRegions}
              playerCountryCode={selectedCountry || undefined}
              polities={currentWorld?.polities}
            />
          </div>

          {/* Панель справа */}
          <div className="game-panel">
            <div className="turn-header" style={{ display: 'none' }}>
              <span className="turn-number">ХОД {currentGame?.currentTurn || 1}</span>
            </div>

            {/* Country selector - locked to player's region */}
            <div className="country-selector">
              <label>Ваша страна:</label>
              <div className="country-locked">
                {currentGame?.players[0] && (
                  <span style={{ color: currentWorld?.polities?.[playerPolityId]?.color || '#fff' }}>
                    {currentWorld?.polities?.[playerPolityId]?.name
                      || regions.find(r => r.id === currentGame.players[0].regionId)?.name
                      || 'Неизвестно'}
                  </span>
                )}
              </div>
            </div>

            {/* Выбранный регион и его владелец */}
            {currentRegion && (
              <div className="country-info">
                <div className="country-name" style={{ color: currentRegion.color }}>
                  {currentRegion.name}
                </div>
                {currentRegion.owner && currentRegion.owner !== 'neutral'
                  && currentWorld?.polities?.[currentRegion.owner]
                  && currentWorld.polities[currentRegion.owner].name !== currentRegion.name && (
                  <div className="country-owner">{currentWorld.polities[currentRegion.owner].name}</div>
                )}
              </div>
            )}

            {/* Save/Load buttons */}
            <div className="save-load-section">
              <button
                className="btn-save"
                disabled={loading}
                onClick={() => setShowSaveModal(true)}
              >
                💾 Сохранить
              </button>
              <button
                className="btn-load"
                disabled={loading}
                onClick={async () => {
                  try {
                    const data = await savesApi.list();
                    const save = data.saves.find(item => item.game_id === currentGame?.id && item.name !== '__rewind__');
                    if (!save) {
                      alert('Нет ручных сохранений для текущей игры');
                      return;
                    }
                    if (confirm(`Загрузить "${save.name}" (Ход ${save.current_turn})?`)) {
                      await handleResumeSave(save);
                    }
                  } catch (e) {
                    console.error(e);
                    alert('Ошибка загрузки');
                  }
                }}
              >
                📂 Загрузить
              </button>
              <button
                className="btn-edit-prompt"
                onClick={() => setShowPromptEditor(true)}
                title="Редактировать промпт мира"
              >
                📝 Промпт
              </button>
            </div>

            {/* Events from last turn */}
            {history.length > 0 && history[history.length - 1].events && (
              <div className="events-section">
                <h4>📌 События</h4>
                <div className="events-list">
                  {(history[history.length - 1].events || []).map((event, i) => (
                    <div key={i} className="event-item">{event}</div>
                  ))}
                </div>
              </div>
            )}

            {/* Этап 6: FAB-группа (действия) */}
            {!showActions && !showChats && (
              <Fab items={[
                { icon: '💬', title: 'Дипломатические чаты', onClick: () => setShowChats(true) },
                { icon: '⚡', title: 'Действия', onClick: openActionsPanel },
              ]} />
            )}

            {/* Floating Actions Panel */}
            {showActions && (
              <div
                ref={actionsRef}
                className={`floating-advisor-panel ${actionsMaximized ? 'maximized' : ''}`}
                style={{
                  width: actionsMaximized ? '90%' : `${actionsSize.width}px`,
                  height: actionsMaximized ? '80vh' : `${actionsSize.height}px`,
                  left: actionsMaximized ? '5%' : '20px',
                  bottom: actionsMaximized ? '10vh' : '80px',
                }}
              >
                {/* Resize handle */}
                {!actionsMaximized && (
                  <div
                    className="resize-handle"
                    onMouseDown={() => setIsResizing(true)}
                  />
                )}

                <div className="floating-advisor-header">
                  <div className="panel-title">⚡ Панель управления</div>
                  <div className="header-buttons">
                    <button
                      className="btn-maximize"
                      onClick={() => setActionsMaximized(!actionsMaximized)}
                      title={actionsMaximized ? 'Свернуть' : 'Развернуть'}
                    >
                      {actionsMaximized ? '−' : '□'}
                    </button>
                    <button className="btn-close" onClick={() => setShowActions(false)}>×</button>
                  </div>
                </div>

                {/* Этап 3: вкладки панели — Предложения | Советник */}
                <div className="advisor-tabs-row">
                  <button
                    className={`advisor-tab ${panelTab === 'suggestions' ? 'active' : ''}`}
                    onClick={() => setPanelTab('suggestions')}
                  >
                    Предложения
                  </button>
                  <button
                    className={`advisor-tab ${panelTab === 'advisor' ? 'active' : ''}`}
                    onClick={() => setPanelTab('advisor')}
                  >
                    Советник
                  </button>
                </div>

                {/* Actions Content */}
                {panelTab === 'suggestions' && (
                <div className="suggestions-content">
                  {/* Generate Button */}
                  <button
                    className="btn-generate-suggestions"
                    onClick={refreshSuggestions}
                  >
                    🔄 Сгенерировать действия
                  </button>

                  {/* Actions List */}
                  {suggestions.length > 0 && (
                    <div className="suggestions-list">
                      {suggestions.map((s, i) => (
                        <div key={i} className="suggestion-item">
                          <div className="suggestion-topic">📌 {s.topic}</div>
                          <div className="suggestion-description">{s.description}</div>
                          {s.actions?.map((a: any, ai: number) => (
                            <div
                              key={ai}
                              className="suggestion-action"
                              onClick={() => {
                                if (loading || pendingActions.length >= 20) return;
                                const text = a.content;
                                addPendingAction({
                                  id: `suggestion-${Date.now()}-${ai}`,
                                  text
                                });
                              }}
                            >
                              + {a.title}: {a.content}
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Pending Actions Section */}
                  <div className="pending-actions-section">
                    <div className="pending-header">Ожидают обработки:</div>
                    {pendingActions.length === 0 ? (
                      <div className="pending-empty">Нет действий</div>
                    ) : (
                      <div className="pending-list">
                        {pendingActions.map((action, index) => (
                          <div key={action.id} className="pending-item">
                            <span className="pending-number">{index + 1}.</span>
                            <span className="pending-text">{action.text}</span>
                            <button
                              className="btn-remove-pending"
                              disabled={loading}
                              onClick={() => removePendingAction(action.id)}
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Manual Action Input */}
                  <div className="manual-action-input">
                    <textarea
                      maxLength={2000}
                      value={newActionText}
                      onChange={(e) => {
                        setNewActionText(e.target.value);
                        setActionError('');
                      }}
                      placeholder="Опишите действие своими словами…"
                      rows={2}
                    />
                    <div className="manual-action-toolbar">
                      <button
                        type="button"
                        className="btn-enhance-action"
                        onClick={handleEnhanceAction}
                        disabled={!newActionText.trim() || enhancingAction || listening}
                        title="Улучшить формулировку с помощью локальной модели"
                      >
                        {enhancingAction ? '✨ Улучшаю…' : '✨ Улучшить'}
                      </button>
                      <button
                        type="button"
                        className={`btn-voice-action${listening ? ' active' : ''}`}
                        onClick={handleVoiceInput}
                        disabled={enhancingAction}
                        title="Голосовой ввод браузера"
                      >
                        {listening ? '■ Остановить' : '🎤 Диктовка'}
                      </button>
                      <button
                        type="button"
                        className="btn-add-pending"
                        onClick={() => {
                          if (newActionText.trim() && currentGame) {
                            const text = newActionText.trim();
                            addPendingAction({ id: `manual-${Date.now()}`, text });
                            setNewActionText('');
                            setActionError('');
                          }
                        }}
                        disabled={loading || listening || !newActionText.trim() || enhancingAction || newActionText.trim().length > 2000 || pendingActions.length >= 20}
                      >
                        + Добавить
                      </button>
                    </div>
                    {actionError && <div className="action-input-error" role="alert">{actionError}</div>}
                  </div>
                </div>
                )}

                {/* Этап 3: вкладка живого Советника (стриминг + проактивные сводки) */}
                {panelTab === 'advisor' && currentGame && (
                  <AdvisorChat gameId={currentGame.id} />
                )}

                {/* Submit Button */}
                {panelTab === 'suggestions' && (
                <div className="suggestions-footer">
                  <button
                    className="btn-submit-actions"
                    disabled={pendingActions.length === 0 || loading}
                    onClick={() => {
                      if (pendingActions.length === 0) return;
                      setShowActions(false);
                      setShowJumpMenu(true);
                    }}
                  >
                    Выбрать период · приказов: {pendingActions.length} →
                  </button>
                </div>
                )}
              </div>
            )}

            {showChats && currentGame && (
              <DiplomacyPanel
                gameId={currentGame.id}
                playerPolityId={playerPolityId}
                polities={currentWorld.polities || {}}
                onClose={() => setShowChats(false)}
              />
            )}

            {/* History */}
            <div className="history-section">
              <h4>История</h4>
              <div className="history-list">
                {history.map((item, i) => (
                  <div key={i} className="history-item">
                    <div className="history-header">
                      <span className="history-turn">Ход {item.turn}</span>
                      {item.periodStart && item.periodEnd ? (
                        <span className="history-date">
                          📅 {formatDateRange(item.periodStart, item.periodEnd)}
                        </span>
                      ) : item.date && (
                        <span className="history-date">📅 {item.date}</span>
                      )}
                    </div>
                    <div className="history-action">→ {item.action}</div>
                    <div className="history-result">{renderMarkdown(item.result)}</div>
                    {item.timelineEvents && item.timelineEvents.length > 0 ? (
                      <div className="history-timeline-events">
                        {item.timelineEvents.map((event, ei) => (
                          <div key={`${event.date}-${ei}`} className={`history-event-card ${event.kind || 'world'}`}>
                            <div className="history-event-card-meta">
                              <span>{event.kind === 'reaction' ? 'Реакция' : event.kind === 'independent' ? 'Событие мира' : 'Событие'}</span>
                              {event.date && <time>{event.date}</time>}
                            </div>
                            <div className="history-event-card-title">{event.headline}</div>
                            {event.description && <div className="history-event-card-description">{renderMarkdown(event.description)}</div>}
                          </div>
                        ))}
                      </div>
                    ) : item.events && item.events.length > 0 && (
                      <div className="history-events">
                        {item.events.map((event, ei) => (
                          <div key={ei} className="history-event">• {event}</div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <div ref={historyEndRef} />
              </div>
            </div>

            {/* Back button */}
            <button className="btn-back" onClick={leaveGame}>
              ← В меню
            </button>

            {/* Этап 6: модалка сохранения игры (вместо prompt()) */}
            <SaveGameModal
              open={showSaveModal}
              defaultName={`Игра ${new Date().toLocaleString('ru-RU')}`}
              onClose={() => setShowSaveModal(false)}
              onSave={async (name) => {
                if (!currentGame) return;
                try {
                  await gameApi.saveGame(currentGame.id, name);
                  setShowSaveModal(false);
                } catch (e) {
                  console.error(e);
                  alert(e instanceof Error ? e.message : 'Ошибка сохранения');
                }
              }}
            />

            {showPromptEditor && currentGame && (
              <InstructionsEditor
                gameId={currentGame.id}
                world={currentWorld}
                onClose={() => setShowPromptEditor(false)}
                onSaved={instructions => setCurrentWorld({ ...currentWorld, ...instructions })}
              />
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="app">
      {/* Этап 6: полноэкранный лоадер генерации мира с этапами */}
      {loading && currentView === 'select-country' && (
        <GameLoader title="Создание мира…" phase="Раскладываем государства по карте…" />
      )}
      {/* Этап 6: лоадер при возобновлении сохранённой игры */}
      {loading && currentView === 'menu' && (
        <GameLoader title="Загрузка игровых данных…" />
      )}
      {currentView === 'menu' && renderMenu()}
      {currentView === 'select-template' && (
        <TemplateSelector
          onSelect={(template) => {
            setSelectedTemplate(template);
            setCurrentView('select-country');
          }}
          onBack={() => setCurrentView('menu')}
        />
      )}
      {currentView === 'select-country' && selectedTemplate && (
        <div>
          <div className="difficulty-selector">
            <label htmlFor="difficulty-select">Сложность:</label>
            <select
              id="difficulty-select"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value)}
            >
              <option value="story">История (очень легко)</option>
              <option value="easy">Легко</option>
              <option value="normal">Обычная</option>
              <option value="hard">Сложно</option>
              <option value="very_hard">Очень сложно</option>
            </select>
          </div>
          <CountrySelector
          template={selectedTemplate}
          onSelect={async (countryCode) => {
            setSelectedCountry(countryCode);
            setLoading(true);
            try {
              const worldData = await worldApi.generateFromTemplate(
                selectedTemplate.id,
                countryCode
              );

              // Use correct region ID (prefixed with worldId)
              const actualRegionId = worldData.regionIds?.[countryCode] || countryCode;

              const gameResponse = await gameApi.create({
                world_id: worldData.worldId,
                player_name: 'Player',
                player_region_id: actualRegionId,
                difficulty,
              });

              enterGame(await gameApi.get(gameResponse.game_id));
            } catch (e) {
              console.error('[Game] Failed to generate world:', e);
              alert('Failed to generate world. Please try again.');
              setCurrentView('menu');
            } finally {
              setLoading(false);
            }
          }}
          onBack={() => setCurrentView('select-template')}
        />
        </div>
      )}
      {currentView === 'game' && renderGame()}
      {settingsModal && (
        <LLMSettingsModal
          onboarding={settingsModal.onboarding}
          onClose={() => setSettingsModal(null)}
          onSaved={view => {
            setLlmView(view);
            refreshUsage();
            if (view.configured) settingsModal.then?.();
          }}
        />
      )}
    </div>
  );
}

export default App;
