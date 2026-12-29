/**
 * Open-Pax — Этап 6: Landing (стартовый экран-лендинг)
 * =====================================================
 * Референс: docs/ref/pax_home.png — звёздное небо, горизонт планеты,
 * крупный заголовок и центральная градиентная CTA-кнопка.
 *
 * Самодостаточный компонент: сам загружает список сохранений (savesApi.list),
 * сам фильтрует служебные снапшоты отката (`__rewind__`).
 * Стили: конец frontend/src/index.css, секция «Этап 6: Landing».
 */

import { useEffect, useState } from 'react';
import {
  gamesHubApi, savesApi,
  type GameSummary, type LLMSettingsView, type SaveSummary,
} from '../../services/api';

export interface LandingProps {
  /** Переход к созданию новой игры */
  onNewGame: () => void;
  /** Продолжить текущую кампанию (её состояние уже сохраняется после каждого хода) */
  onResumeGame: (gameId: string) => void;
  /** Продолжить игру из сохранения (объект из savesApi.list) */
  onResumeSave: (save: SaveSummary) => void;
  /** Текущие настройки модели ИИ (null — ещё грузятся или сервер недоступен) */
  llmView?: LLMSettingsView | null;
  /** Открыть окно «Модель ИИ» */
  onOpenSettings?: () => void;
}

const DIFFICULTY_LABELS: Record<string, string> = {
  story: 'Очень легко',
  easy: 'Легко',
  normal: 'Обычная',
  hard: 'Сложно',
  very_hard: 'Невозможно',
};

/** «1951-01-01» → «1 января 1951» */
function formatGameDate(value?: string): string {
  if (!value) return '';
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Дата/время сохранения → «12 января 2025 г., 14:32» */
function formatSavedAt(value?: string): string {
  if (!value) return '';
  // SQLite datetime('now') хранит UTC без суффикса — трактуем как UTC
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const d = new Date(normalized);
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function Landing(props: LandingProps) {
  const { onNewGame, onResumeGame, onResumeSave, llmView, onOpenSettings } = props;
  const jumpModel = llmView?.effective?.jump;
  const presetLabel = llmView?.presets.find(p => p.id === llmView.settings?.presetId)?.label;

  const [games, setGames] = useState<GameSummary[]>([]);
  const [saves, setSaves] = useState<SaveSummary[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [menuGameId, setMenuGameId] = useState<string | null>(null);
  const [gamesBusy, setGamesBusy] = useState(false);
  const [gamesError, setGamesError] = useState('');

  const loadGames = async () => {
    try {
      const result = await gamesHubApi.list();
      setGames(result.games);
      setGamesError('');
    } catch (error) {
      setGamesError(error instanceof Error ? error.message : 'Не удалось загрузить текущие игры');
    }
  };

  useEffect(() => { void loadGames(); }, []);

  const runGameAction = async (action: () => Promise<unknown>) => {
    setGamesBusy(true);
    setGamesError('');
    setMenuGameId(null);
    try {
      await action();
      await loadGames();
    } catch (error) {
      setGamesError(error instanceof Error ? error.message : 'Не удалось изменить игру');
    } finally {
      setGamesBusy(false);
    }
  };

  const visibleGames = games.filter(game => showHidden || !game.hidden);

  // Загружаем сохранения при монтировании; пустое состояние/ошибка — секция скрыта
  useEffect(() => {
    let cancelled = false;
    savesApi
      .list()
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data?.saves) ? data.saves : [];
        // `__rewind__` — служебный снапшот отката хода, не показываем как сейв
        setSaves(list.filter((s: any) => s && s.name !== '__rewind__'));
      })
      .catch((e) => {
        console.warn('[Landing] Не удалось загрузить сохранения:', e);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="landing">
      {/* ===== Hero: звёздное небо + горизонт планеты (pax_home.png) ===== */}
      <div className="landing-hero">
        {onOpenSettings && (
          <button
            type="button"
            className={`landing-model-btn${llmView && !llmView.configured ? ' warn' : ''}`}
            onClick={onOpenSettings}
            title="Модель ИИ: ключ, подписка или локальный сервер"
          >
            {!llmView
              ? '⚙ Модель ИИ'
              : llmView.configured
                ? `⚙ ${presetLabel ?? jumpModel?.provider ?? 'Модель'} · ${jumpModel?.model ?? ''}`
                : '⚠ Подключите модель ИИ'}
          </button>
        )}
        <div className="landing-stars" />
        <div className="landing-planet" />

        <div className="landing-hero-content">
          <h1 className="landing-title">Open-Pax</h1>
          <p className="landing-subtitle">Симулятор альтернативной истории</p>

          <div className="landing-cta-row">
            <button className="landing-cta" onClick={onNewGame}>
              Новая игра <span className="landing-cta-arrow">→</span>
            </button>
          </div>
        </div>
      </div>

      <div className="landing-sections">
        <section className="landing-section">
          <div className="landing-games-heading">
            <h2 className="landing-section-title">Ваши игры</h2>
            {games.some(game => game.hidden) && (
              <label className="landing-hidden-toggle">
                <input type="checkbox" checked={showHidden} onChange={e => setShowHidden(e.target.checked)} />
                Показать скрытые
              </label>
            )}
          </div>
          {gamesError && <div className="landing-games-error" role="alert">{gamesError}</div>}
          <div className="landing-saves-grid">
            {visibleGames.map(game => (
              <article key={game.id} className={`landing-save-card landing-game-card${game.hidden ? ' hidden' : ''}`}>
                <div className="landing-game-world" style={{ borderColor: game.playerColor || '#667eea' }}>
                  {game.worldName}
                </div>
                <div className="landing-game-title-row">
                  <div className="landing-save-name">{game.name}</div>
                  <button
                    type="button"
                    className="landing-game-menu-toggle"
                    aria-label={`Действия с игрой ${game.name}`}
                    aria-expanded={menuGameId === game.id}
                    onClick={() => setMenuGameId(menuGameId === game.id ? null : game.id)}
                    disabled={gamesBusy}
                  >
                    ⋯
                  </button>
                </div>
                {menuGameId === game.id && (
                  <div className="landing-game-menu">
                    <button type="button" onClick={() => {
                      const name = window.prompt('Название игры', game.name)?.trim();
                      if (name) void runGameAction(() => gamesHubApi.update(game.id, { name }));
                    }}>Переименовать</button>
                    <button type="button" onClick={() => void runGameAction(() => gamesHubApi.duplicate(game.id))}>
                      Дублировать
                    </button>
                    <button type="button" onClick={() => void runGameAction(() => gamesHubApi.update(game.id, { hidden: !game.hidden }))}>
                      {game.hidden ? 'Показать в списке' : 'Скрыть'}
                    </button>
                    <button type="button" className="danger" onClick={() => {
                      if (window.confirm(`Удалить «${game.name}» вместе с историей и сохранениями?`)) {
                        void runGameAction(async () => {
                          await gamesHubApi.remove(game.id);
                          setSaves(current => current.filter(save => save.game_id !== game.id));
                        });
                      }
                    }}>Удалить</button>
                  </div>
                )}
                <div className="landing-save-meta">
                  <span className="landing-save-turn">Ход {game.currentTurn}</span>
                  <span>{formatGameDate(game.currentDate)}</span>
                  <span>{DIFFICULTY_LABELS[game.difficulty] ?? game.difficulty}</span>
                  {game.hidden && <span>Скрыта</span>}
                </div>
                <div className="landing-save-date">Изменена: {formatSavedAt(game.updatedAt)}</div>
                <button className="landing-save-play landing-game-play" onClick={() => onResumeGame(game.id)}>
                  ▶ Продолжить
                </button>
              </article>
            ))}
            {visibleGames.length === 0 && !gamesError && (
              <div className="landing-games-empty">Начните новую кампанию — она появится здесь и сохранится автоматически.</div>
            )}
          </div>
        </section>

        {saves.length > 0 && (
          <section className="landing-section">
            <h2 className="landing-section-title">Ручные сохранения</h2>
            <div className="landing-saves-grid">
              {saves.map(save => (
                <div key={save.id} className="landing-save-card">
                  <div className="landing-save-name">{save.name || 'Сохранение'}</div>
                  <div className="landing-save-meta">
                    <span className="landing-save-turn">Ход {save.current_turn}</span>
                    <span>{formatGameDate(save.current_date)}</span>
                  </div>
                  <div className="landing-save-date">Сохранено: {formatSavedAt(save.saved_at)}</div>
                  <button className="landing-save-play" onClick={() => onResumeSave(save)}>
                    ▶ Играть
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
