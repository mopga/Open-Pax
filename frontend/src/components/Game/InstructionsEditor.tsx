import React, { useEffect, useState } from 'react';
import { gameApi } from '../../services/api';
import type { World, WorldInstructions } from '../../types';

type PromptSlot = 'lore' | 'rules' | 'simulation' | 'converter' | 'suggestions' | 'advisor' | 'chat';

const SLOTS: { id: PromptSlot; label: string; hint: string }[] = [
  { id: 'lore', label: 'Лор мира', hint: 'Начальная история и состояние мира до первого раунда.' },
  { id: 'rules', label: 'Правила симуляции', hint: 'Ограничения, цели и особые механики, обязательные для модели.' },
  { id: 'simulation', label: 'Скачок вперёд', hint: 'Шаблон событий мира. Доступны ${PLAYER_POLITY}, ${GRAND_MAP_DESCRIPTION}, ${ALL_EVENTS_WITH_CONSOLIDATION}.' },
  { id: 'converter', label: 'Действия', hint: 'Шаблон улучшения и преобразования приказов. Текущий приказ: ${DESCRIPTION_ACTION_TEXT}.' },
  { id: 'suggestions', label: 'Подсказки', hint: 'Шаблон стратегических тем и вариантов действий.' },
  { id: 'advisor', label: 'Советник', hint: 'Роль и стиль советника; вопрос и история диалога добавляются автоматически.' },
  { id: 'chat', label: 'Дипломатия', hint: 'Роль дипломата; участники и текущая переписка добавляются автоматически.' },
];

interface InstructionsEditorProps {
  gameId: string;
  world: World;
  onClose: () => void;
  onSaved: (instructions: WorldInstructions) => void;
}

export function InstructionsEditor({ gameId, world, onClose, onSaved }: InstructionsEditorProps) {
  const [activeSlot, setActiveSlot] = useState<PromptSlot>('lore');
  const [basePrompt, setBasePrompt] = useState(world.basePrompt);
  const [simulationRules, setSimulationRules] = useState(world.simulationRules);
  const [prompts, setPrompts] = useState<Record<string, string>>({ ...world.prompts });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  const slot = SLOTS.find(item => item.id === activeSlot)!;
  const activeText = activeSlot === 'lore'
    ? basePrompt
    : activeSlot === 'rules'
      ? simulationRules
      : prompts[activeSlot] ?? '';

  const updateActiveText = (value: string) => {
    if (activeSlot === 'lore') {
      setBasePrompt(value);
      return;
    }
    if (activeSlot === 'rules') {
      setSimulationRules(value);
      return;
    }
    setPrompts(current => ({ ...current, [activeSlot]: value }));
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const instructions = await gameApi.updateInstructions(gameId, { basePrompt, simulationRules, prompts });
      onSaved(instructions);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить инструкции');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="prompt-editor-modal">
      <div className="prompt-editor-overlay" onClick={() => { if (!saving) onClose(); }} />
      <section className="prompt-editor-content instructions-editor" role="dialog" aria-modal="true" aria-labelledby="instructions-title">
        <header className="prompt-editor-header">
          <div>
            <h3 id="instructions-title">Промпты и правила игры</h3>
            <span className="instructions-world">{world.name}</span>
          </div>
          <button type="button" className="btn-close-prompt" onClick={onClose} disabled={saving} aria-label="Закрыть">×</button>
        </header>

        <div className="prompt-slot-tabs" role="tablist" aria-label="Редактируемые инструкции">
          {SLOTS.map(item => (
            <button
              type="button"
              role="tab"
              key={item.id}
              aria-selected={activeSlot === item.id}
              className={`prompt-slot${activeSlot === item.id ? ' active' : ''}`}
              onClick={() => setActiveSlot(item.id)}
            >
              {item.label}
              {item.id !== 'lore' && item.id !== 'rules' && prompts[item.id]?.trim() && <span title="Переопределён">●</span>}
            </button>
          ))}
        </div>

        <div className="prompt-slot-body" role="tabpanel">
          <div className="prompt-slot-description">
            <strong>{slot.label}</strong>
            <span>{slot.hint}</span>
            {activeSlot !== 'lore' && activeSlot !== 'rules' && !activeText.trim() && (
              <span>Пусто — используется встроенный промпт Open-Pax.</span>
            )}
          </div>
          <textarea
            className="prompt-editor-textarea instructions-textarea"
            value={activeText}
            maxLength={50_000}
            onChange={event => updateActiveText(event.target.value)}
            aria-label={slot.label}
            spellCheck={false}
          />
        </div>

        {error && <div className="action-input-error" role="alert">{error}</div>}
        <footer className="prompt-editor-footer">
          <span className="char-count">{activeText.length} / 50 000 символов</span>
          <div className="prompt-editor-actions">
            <button type="button" className="btn-cancel-prompt" onClick={onClose} disabled={saving}>Отмена</button>
            <button type="button" className="btn-save-prompt" onClick={save} disabled={saving}>
              {saving ? 'Сохраняю…' : 'Сохранить и применить'}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

export default InstructionsEditor;
