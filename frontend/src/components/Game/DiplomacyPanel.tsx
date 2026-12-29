import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, diplomacyApi, type DiplomaticChat } from '../../services/api';
import type { Polity } from '../../types';

interface DiplomacyPanelProps {
  gameId: string;
  playerPolityId: string;
  polities: Record<string, Polity>;
  onClose: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Не удалось выполнить запрос дипломатии';
}

function formatTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function DiplomacyPanel({ gameId, playerPolityId, polities, onClose }: DiplomacyPanelProps) {
  const [chats, setChats] = useState<DiplomaticChat[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const active = chats.find(chat => chat.id === activeId) ?? null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    diplomacyApi.list(gameId)
      .then(result => { if (!cancelled) setChats(result.chats); })
      .catch(e => { if (!cancelled) setError(errorMessage(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [gameId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [active?.messages.length]);

  const available = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ru');
    return Object.values(polities)
      .filter(p => p.id !== playerPolityId && p.id !== 'neutral')
      .filter(p => !needle || `${p.name} ${p.id}`.toLocaleLowerCase('ru').includes(needle))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }, [polities, playerPolityId, query]);

  const acceptChat = (chat: DiplomaticChat) => {
    setChats(current => {
      const index = current.findIndex(item => item.id === chat.id);
      if (index < 0) return [chat, ...current];
      const next = [...current];
      next[index] = chat;
      return next;
    });
    setActiveId(chat.id);
  };

  const startCreate = () => {
    setActiveId(null);
    setCreating(true);
    setManaging(false);
    setSelected([]);
    setTitle('');
    setQuery('');
    setError('');
  };

  const toggleParticipant = (id: string) => {
    setSelected(current => current.includes(id)
      ? current.filter(item => item !== id)
      : [...current, id]);
  };

  const createChat = async () => {
    if (selected.length === 0 || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await diplomacyApi.create(gameId, selected);
      acceptChat(result.chat);
      setCreating(false);
      setSelected([]);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const startManaging = () => {
    if (!active) return;
    setSelected(active.participantIds);
    setTitle(active.title);
    setManaging(true);
    setQuery('');
    setError('');
  };

  const saveManaging = async () => {
    if (!active || selected.length === 0 || !title.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await diplomacyApi.update(gameId, active.id, {
        title: title.trim(), participantIds: selected,
      });
      acceptChat(result.chat);
      setManaging(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const removeChat = async () => {
    if (!active || busy) return;
    if (!window.confirm('Удалить чат? Его сообщения больше не будут влиять на следующий ход.')) return;
    setBusy(true);
    setError('');
    try {
      await diplomacyApi.remove(gameId, active.id);
      setDraft('');
      setChats(current => current.filter(chat => chat.id !== active.id));
      setActiveId(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    const content = draft.trim();
    if (!active || !content || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await diplomacyApi.send(gameId, active.id, content);
      acceptChat(result.chat);
      setDraft('');
    } catch (e) {
      // При 502 сервер уже записал реплику игрока. Повторять нужно только ответ.
      if (e instanceof ApiError && e.status === 502) {
        setDraft('');
        setError('Сообщение сохранено. Нажмите «Ход собеседника», чтобы повторить запрос.');
        try {
          const result = await diplomacyApi.list(gameId);
          setChats(result.chats);
        } catch { /* сообщение останется в БД */ }
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const speak = async () => {
    if (!active || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await diplomacyApi.speak(gameId, active.id);
      acceptChat(result.chat);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const selectionView = creating || managing;
  const participantNames = active?.participantIds
    .map(id => polities[id]?.name ?? id)
    .join(', ') ?? '';

  return (
    <section className="diplomacy-panel" aria-label="Дипломатические чаты">
      <header className="diplomacy-header">
        <div className="diplomacy-heading">
          {(active || creating) && (
            <button
              type="button"
              className="diplomacy-back"
              aria-label="Назад к списку чатов"
              disabled={busy}
              onClick={() => {
                setDraft('');
                setActiveId(null);
                setCreating(false);
                setManaging(false);
                setError('');
              }}
            >
              ←
            </button>
          )}
          <div>
            <h3>{creating ? 'Новый дипломатический чат' : managing ? 'Участники чата' : active?.title ?? 'Дипломатия'}</h3>
            {active && !managing && <span>{participantNames}</span>}
          </div>
        </div>
        <button type="button" className="btn-close" onClick={onClose} aria-label="Закрыть дипломатию">×</button>
      </header>

      {error && <div className="diplomacy-error" role="alert">{error}</div>}

      {selectionView ? (
        <>
          {managing && (
            <input
              className="diplomacy-search"
              value={title}
              maxLength={120}
              onChange={e => setTitle(e.target.value)}
              aria-label="Название чата"
            />
          )}
          <input
            className="diplomacy-search"
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Найти государство…"
            aria-label="Поиск государства"
          />
          <div className="diplomacy-country-list">
            {available.map(polity => (
              <label key={polity.id} className="diplomacy-country">
                <input
                  type="checkbox"
                  checked={selected.includes(polity.id)}
                  onChange={() => toggleParticipant(polity.id)}
                  disabled={busy || (!selected.includes(polity.id) && selected.length >= 8)}
                />
                <span className="diplomacy-country-color" style={{ backgroundColor: polity.color }} />
                <span>{polity.name}</span>
              </label>
            ))}
            {available.length === 0 && <div className="diplomacy-empty">Ничего не найдено.</div>}
          </div>
          <div className="diplomacy-footer">
            <button
              type="button"
              className="diplomacy-primary"
              disabled={busy || selected.length === 0 || (managing && !title.trim())}
              onClick={managing ? saveManaging : createChat}
            >
              {busy ? 'Сохраняю…' : managing ? 'Сохранить участников' : `Начать чат · ${selected.length}`}
            </button>
          </div>
        </>
      ) : active ? (
        <>
          <div className="diplomacy-chat-actions">
            <button type="button" onClick={startManaging} disabled={busy}>Участники</button>
            <button type="button" onClick={removeChat} disabled={busy} className="danger">Удалить чат</button>
          </div>
          <div className="diplomacy-messages" aria-live="polite">
            {active.messages.length === 0 ? (
              <div className="diplomacy-empty">Начните переговоры. Сообщения будут учтены при следующем ходе.</div>
            ) : active.messages.map(message => (
              <article key={message.id} className={`diplomacy-message ${message.role}`}>
                <div className="diplomacy-message-meta">
                  <strong>{message.senderName}</strong>
                  <time>{formatTime(message.createdAt)}</time>
                </div>
                <p>{message.content}</p>
              </article>
            ))}
            {busy && <div className="diplomacy-waiting">Собеседник формулирует ответ…</div>}
            <div ref={endRef} />
          </div>
          <div className="diplomacy-composer">
            <textarea
              value={draft}
              rows={3}
              maxLength={4000}
              placeholder="Сообщение от имени вашего государства…"
              disabled={busy}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="diplomacy-composer-actions">
              <button type="button" onClick={speak} disabled={busy}>Ход собеседника</button>
              <button type="button" className="diplomacy-primary" onClick={send} disabled={busy || !draft.trim()}>
                {busy ? 'Жду ответ…' : 'Отправить'}
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="diplomacy-list-heading">
            <span>Переговоры влияют на следующий ход</span>
            <button type="button" className="diplomacy-primary" onClick={startCreate}>Новый чат</button>
          </div>
          <div className="diplomacy-chat-list">
            {loading ? <div className="diplomacy-empty">Загрузка чатов…</div> : chats.length === 0 ? (
              <div className="diplomacy-empty">
                Пока нет переговоров. Выберите одну страну для личного чата или несколько для совместных переговоров.
              </div>
            ) : chats.map(chat => {
              const last = chat.messages[chat.messages.length - 1];
              return (
                <button
                  type="button"
                  key={chat.id}
                  className="diplomacy-chat-item"
                  onClick={() => { setActiveId(chat.id); setError(''); }}
                >
                  <span className="diplomacy-chat-title">{chat.title}</span>
                  <span className="diplomacy-chat-participants">
                    {chat.participantIds.map(id => polities[id]?.name ?? id).join(', ')}
                  </span>
                  <span className="diplomacy-chat-last">
                    {last ? `${last.senderName}: ${last.content}` : 'Сообщений пока нет'}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export default DiplomacyPanel;
