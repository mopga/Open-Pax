/**
 * Интеграционные тесты Этапа 2 (с заглушкой LLM):
 *   voided-действия попадают в ленту, rewind откатывает ход,
 *   Intervene обрывает пачку событий, консолидация истории,
 *   сложность доезжает до промпта, auto-jump берёт дату из targetDate.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import os from 'os';
import { deferred } from './deferred';
import path from 'path';
import fs from 'fs';
import type { gameRepository as GameRepositoryValue } from '../src/repositories';
import { PromptBuilder } from '../src/prompt-builder';

const TEST_DB = path.join(os.tmpdir(), `open-pax-stage2-${process.pid}-${Date.now()}.db`);
process.env.OPEN_PAX_DB_PATH = TEST_DB;

let db: any;
let worldRepository: any;
let initSessionRegistry: any;
let getSessionRegistry: any;
let gameRepository: typeof GameRepositoryValue;

/** Последний промпт симуляции, ушедший в «LLM» */
let capturedPrompt = '';
/** Счётчик вызовов механики consolidation */
let consolidationCalls = 0;
let consolidationPrompt = '';
/** Счётчики для проверки атомарности раунда */
let converterCalls = 0;
let jumpCalls = 0;
let npcCalls = 0;
/** Режим ответа заглушки на механику jump */
let jumpMode: 'normal' | 'quiet' | 'voided' | 'auto' | 'intervene' | 'atomic' = 'normal';
let jumpGate: Promise<void> | null = null;
let notifyJumpStarted: (() => void) | null = null;

const WORLD_ID = 'stage2_world';

function jumpResponse(): any {
  switch (jumpMode) {
    case 'quiet':
      return {
        events: [
          { headline: 'Правительство отреагировало на приказ', description: 'Решение игрока начало менять политику.', date: '1951-01-10', kind: 'reaction', mapChanges: [] },
          { headline: 'Мировая экономика продолжила меняться', description: 'Политии действовали самостоятельно.', date: '1951-01-20', kind: 'independent', mapChanges: [] },
        ],
        narration: 'Мир развивался без новых приказов игрока.',
        voided: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'voided':
      return {
        events: [],
        narration: 'Советники отговорили правительство от безумной затеи.',
        voided: [{ action: 'Захватить весь мир за неделю', reason: 'Нереалистично для 1951 года' }],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
    case 'auto':
      return {
        events: [
          { headline: 'Подписан важный договор', description: 'Итог месяцев переговоров.', date: '1951-03-10', mapChanges: [] },
        ],
        narration: 'Время шло до значимого события.',
        voided: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
        targetDate: '1951-03-10',
      };
    case 'intervene':
      return {
        events: [
          { headline: 'ФРГ аннексировала Польшу', description: 'Первое событие.', date: '1951-02-01', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
          { headline: 'ФРГ аннексировала Чехословакию', description: 'Второе событие.', date: '1951-02-10', mapChanges: [{ type: 'transfer', regionName: 'Чехословакия', newOwner: 'ФРГ' }] },
          { headline: 'ФРГ аннексировала Францию', description: 'Третье событие.', date: '1951-02-20', mapChanges: [{ type: 'transfer', regionName: 'Франция', newOwner: 'ФРГ' }] },
        ],
        narration: 'ФРГ захватила Польшу, Чехословакию и Францию.',
        voided: [],
        // Итоговые worldChanges при Intervene применяться НЕ должны
        worldChanges: { regionOwners: { 'Великобритания': 'ФРГ' }, regionColors: {} },
      };
    case 'atomic':
      return {
        events: [{
          headline: 'Формируется батальон', description: 'Часть применяется один раз.', date: '1951-01-20',
          mapChanges: [{ type: 'spawn_battalion', regionName: 'Польша', feature: { type: 'battalion', name: 'Тестовый батальон' } }],
        }],
        narration: 'Батальон сформирован.', voided: [], worldChanges: { regionOwners: {}, regionColors: {} },
      };
    default:
      return {
        events: [
          { headline: 'Польша капитулировала', description: 'Короткая кампания.', date: '1951-01-20', mapChanges: [{ type: 'transfer', regionName: 'Польша', newOwner: 'ФРГ' }] },
        ],
        narration: 'Польша пала.',
        voided: [],
        worldChanges: { regionOwners: {}, regionColors: {} },
      };
  }
}

const stubProvider: any = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string, system: string, user: string) {
    if (mechanic === 'converter') {
      converterCalls++;
      if (user.includes('формате JSON массива')) {
        return {
          content: JSON.stringify([
            { index: 1, type: 'action', text: 'Первое уточнённое действие' },
            { index: 2, type: 'action', text: 'Второе уточнённое действие' },
          ]),
        };
      }
      return { content: JSON.stringify({ type: 'action', text: 'Действие игрока' }) };
    }
    if (mechanic === 'consolidation') {
      consolidationCalls++;
      consolidationPrompt = user;
      return { content: 'КОНСПЕКТ: сжатая история первых раундов' };
    }
    if (mechanic === 'jump') {
      jumpCalls++;
      capturedPrompt = `${system}\n${user}`;
      notifyJumpStarted?.();
      notifyJumpStarted = null;
      if (jumpGate) await jumpGate;
      return { content: JSON.stringify(jumpResponse()) };
    }
    if (mechanic === 'npc') npcCalls++;
    return { content: JSON.stringify({ type: 'develop', description: 'Развитие', priority: 5 }) };
  },
  async stream(mechanic: string, system: string, user: string, onToken: (chars: number) => void, options?: any) {
    const r = await this.generate(mechanic, system, user, options);
    onToken(r.content.length);
    return r;
  },
  clearCache() {},
};

function createGame(difficulty?: string): { gameId: string; playerId: string; session: any } {
  const created = getSessionRegistry().createSession(WORLD_ID, 'Player', `${WORLD_ID}_DEU`, '#FF0000', difficulty);
  return created;
}

beforeAll(async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.99);

  const dbModule = await import('../src/database');
  db = dbModule.default;
  dbModule.initDatabase();

  const repos = await import('../src/repositories');
  worldRepository = repos.worldRepository;
  gameRepository = repos.gameRepository;

  const registryModule = await import('../src/session-registry');
  initSessionRegistry = registryModule.initSessionRegistry;
  getSessionRegistry = registryModule.getSessionRegistry;

  worldRepository.createWithRegions(
    { id: WORLD_ID, name: 'Stage2 World', description: '', startDate: '1951-01-01', basePrompt: 'Тестовый лор', historicalAccuracy: 0.8 },
    [
      { id: `${WORLD_ID}_DEU`, name: 'ФРГ', color: '#FF0000', owner: 'DEU', flag: 'DEU' },
      { id: `${WORLD_ID}_POL`, name: 'Польша', color: '#00FF00', owner: 'POL', flag: 'POL' },
      { id: `${WORLD_ID}_CZE`, name: 'Чехословакия', color: '#0000FF', owner: 'CZE', flag: 'CZE' },
      { id: `${WORLD_ID}_FRA`, name: 'Франция', color: '#FFFF00', owner: 'FRA', flag: 'FRA' },
      { id: `${WORLD_ID}_GBR`, name: 'Великобритания', color: '#FF00FF', owner: 'GBR', flag: 'GBR' },
    ]
  );

  initSessionRegistry(stubProvider);
});

afterAll(() => {
  vi.restoreAllMocks();
  try {
    db?.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = TEST_DB + suffix;
      if (fs.existsSync(f)) fs.rmSync(f);
    }
  } catch { /* tmp */ }
});

describe('Этап 2: voided-действия', () => {
  it('отклонённое симуляцией действие попадает в ленту с пометкой', async () => {
    jumpMode = 'voided';
    const { session } = createGame();
    session.queueAction('Захватить весь мир за неделю');
    const action = await session.processNextAction(30);

    expect(action.status).toBe('completed');
    const events = action.result.events as string[];
    expect(events.some(e => e.includes('⊘ Отклонено') && e.includes('Захватить весь мир за неделю'))).toBe(true);
    expect(events.some(e => e.includes('Нереалистично для 1951 года'))).toBe(true);
    jumpMode = 'normal';
  });
});

describe('Раунд: атомарная обработка очереди', () => {
  it('несколько приказов дают один converter-вызов, один jump и одно продвижение даты', async () => {
    // Без mapChanges, чтобы тест не менял общий шаблон мира для соседних кейсов.
    jumpMode = 'voided';
    converterCalls = 0;
    jumpCalls = 0;
    npcCalls = 0;
    const { gameId, session } = createGame();

    session.queueAction('Укрепить промышленность');
    session.queueAction('Предложить соседям торговый договор');
    const processed = await session.processAllPendingActions(30);

    expect(processed).toHaveLength(2);
    expect(processed.every((a: any) => a.status === 'completed')).toBe(true);
    expect(processed.every((a: any) => a.result.turn === 1)).toBe(true);
    expect(converterCalls).toBe(1);
    expect(jumpCalls).toBe(1);
    expect(npcCalls).toBe(0);
    expect(session.getCurrentTurn()).toBe(2);
    expect(session.getCurrentDate()).toBe('1951-01-31');

    const actionRows = db.prepare('SELECT turn FROM actions WHERE game_id = ? ORDER BY created_at').all(gameId);
    const resultRows = db.prepare('SELECT turn FROM turn_results WHERE game_id = ?').all(gameId);
    expect(actionRows).toHaveLength(2);
    expect(actionRows.every((r: any) => r.turn === 1)).toBe(true);
    expect(resultRows).toHaveLength(1);
    expect(resultRows[0].turn).toBe(1);
    jumpMode = 'normal';
  });
});

describe('Стабильность состояния раунда', () => {
  it('playerId совпадает в реестре, сессии и БД', () => {
    const created = createGame();
    expect(created.session.getPlayer().id).toBe(created.playerId);
    expect(created.session.getPlayer().id).toBe(gameRepository.getPlayers(created.gameId)[0].id);
  });

  it('откатывает память и БД после ошибки commit, повтор не дублирует событие', async () => {
    jumpMode = 'atomic';
    const { gameId, session } = createGame();
    const dateBefore = session.getCurrentDate();
    const turnBefore = session.getCurrentTurn();
    session.queueAction('Сформировать батальон');
    const commitFailure = vi.spyOn(gameRepository, 'addTurnResult').mockImplementationOnce(() => {
      throw new Error('test commit failure');
    });

    try {
      await expect(session.processNextAction(30)).rejects.toThrow('test commit failure');
      expect(session.getCurrentTurn()).toBe(turnBefore);
      expect(session.getCurrentDate()).toBe(dateBefore);
      expect(session.getRegion(`${WORLD_ID}_POL`).objects).toHaveLength(0);
      expect(session.canRewind()).toBe(false);
      expect(db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId).n).toBe(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM turn_results WHERE game_id = ?').get(gameId).n).toBe(0);

      const retried = await session.processNextAction(30);
      expect(retried.status).toBe('completed');
      expect(session.getRegion(`${WORLD_ID}_POL`).objects).toHaveLength(1);
      expect(db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId).n).toBe(1);
      expect(db.prepare('SELECT COUNT(*) AS n FROM turn_results WHERE game_id = ?').get(gameId).n).toBe(1);
      expect(gameRepository.getActions(gameId)[0].playerId).toBe(gameRepository.getPlayers(gameId)[0].id);
      expect(session.canRewind()).toBe(true);

      // Второй неуспешный раунд не должен затирать снапшот первого успешного.
      commitFailure.mockImplementationOnce(() => { throw new Error('second commit failure'); });
      session.queueAction('Второй батальон');
      await expect(session.processNextAction(30)).rejects.toThrow('second commit failure');
      expect(session.canRewind()).toBe(true);
      expect(session.rewind()).not.toBeNull();
      expect(session.getCurrentTurn()).toBe(turnBefore);
      expect(session.getCurrentDate()).toBe(dateBefore);
      expect(session.getRegion(`${WORLD_ID}_POL`).objects).toHaveLength(0);
      expect(db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId).n).toBe(0);
    } finally {
      commitFailure.mockRestore();
      jumpMode = 'normal';
    }
  });

  it('save/load/rewind не обходят блокировку активного хода', async () => {
    // Без mapChanges: общий тестовый мир не должен влиять на следующий rewind.
    jumpMode = 'quiet';
    const { session } = createGame();
    const snapshot = session.save('до активного хода');
    const gate = deferred();
    const started = deferred();
    jumpGate = gate.promise;
    notifyJumpStarted = started.resolve;
    session.queueAction('Длинный ход');
    const processing = session.processNextAction(30);

    try {
      await started.promise;
      expect.soft(() => session.save('во время хода')).toThrow(/обрабатывается|занят/i);
      expect.soft(() => getSessionRegistry().loadSavedGame(snapshot.saveId)).toThrow(/обрабатывается|занят/i);
      expect.soft(() => session.rewind()).toThrow(/обрабатывается|занят/i);
      expect.soft(session.canRewind()).toBe(false);
    } finally {
      jumpGate = null;
      notifyJumpStarted = null;
      gate.resolve();
      await processing;
      jumpMode = 'normal';
    }
    expect(session.getCurrentTurn()).toBe(2);
  });

  it('загрузка старого сейва сбрасывает чужой откат и исправляет ID для следующих приказов', async () => {
    jumpMode = 'quiet';
    try {
      const { session, gameId, playerId } = createGame();
      await session.processTimeSkip(30, ['Первый приказ']);
      const { saveId } = session.save('старая ветка');
      const data = JSON.parse(db.prepare('SELECT data FROM saves WHERE id = ?').get(saveId).data);
      data.players[0].id = data.actions[0].playerId = 'legacy-id';
      db.prepare('UPDATE saves SET data = ? WHERE id = ?').run(JSON.stringify(data), saveId);
      await session.processTimeSkip(30, ['Другая ветка']);
      getSessionRegistry().loadSavedGame(saveId);
      expect.soft(session.canRewind()).toBe(false);
      expect.soft(session.getPlayer().id).toBe(playerId);
      expect.soft(session.getActions()[0].playerId).toBe(playerId);
      await session.processTimeSkip(30, ['После восстановления']);
      expect(gameRepository.getActions(gameId).map(a => a.playerId)).toEqual([playerId, playerId]);
    } finally {
      jumpMode = 'normal';
    }
  });

  it('ошибка restore откатывает и сложность в памяти', () => {
    const { session } = createGame();
    const before = session.difficulty;
    const { saveId } = session.save('для ошибки restore');
    const row = db.prepare('SELECT data FROM saves WHERE id = ?').get(saveId);
    const saveData = JSON.parse(row.data);
    const failure = vi.spyOn(gameRepository, 'replaceHistory').mockImplementationOnce(() => {
      throw new Error('restore failed');
    });
    try {
      expect(() => session.loadFromSave({ ...saveData, difficulty: 'hard' })).toThrow('restore failed');
      expect(session.difficulty).toBe(before);
    } finally {
      failure.mockRestore();
    }
  });

  it('Intervene во время генерации сохраняется до применения событий', async () => {
    jumpMode = 'quiet';
    const { session } = createGame();
    const gate = deferred();
    const started = deferred();
    jumpGate = gate.promise;
    notifyJumpStarted = started.resolve;
    session.queueAction('Ранняя остановка');
    const processing = session.processNextAction(30);
    try {
      await started.promise;
      session.requestIntervene();
    } finally {
      jumpGate = null;
      notifyJumpStarted = null;
      gate.resolve();
    }
    const action = await processing;
    jumpMode = 'normal';
    expect(action.result.timelineEvents).toHaveLength(1);
    expect(action.result.events.some(event => event.includes('Intervene'))).toBe(true);
  });
});

describe('Раунд: автономный time-skip без фиктивного действия', () => {
  it('запускает world jump без converter и не пишет действие игрока', async () => {
    jumpMode = 'quiet';
    converterCalls = 0;
    jumpCalls = 0;
    npcCalls = 0;
    const { gameId, session } = createGame();

    const execution = await session.processTimeSkip(30);

    expect(execution).not.toBeNull();
    expect(execution!.actions).toHaveLength(0);
    expect(execution!.result.narration).toContain('без новых приказов игрока');
    expect(execution!.result.periodStart).toBe('1951-01-01');
    expect(execution!.result.periodEnd).toBe('1951-01-31');
    expect(execution!.result.timelineEvents.map((e: any) => e.kind)).toEqual(['reaction', 'independent']);
    expect(converterCalls).toBe(0);
    expect(jumpCalls).toBe(1);
    expect(npcCalls).toBe(0);
    expect(session.getCurrentTurn()).toBe(2);
    expect(session.getCurrentDate()).toBe('1951-01-31');
    expect(capturedPrompt).toContain('Правила событий этого раунда');
    expect(capturedPrompt).toContain('Игрок не отдавал приказов');
    expect(capturedPrompt).not.toContain('Наблюдать за развитием мира и вести внутреннюю политику');

    const actionRows = db.prepare('SELECT turn, text FROM actions WHERE game_id = ?').all(gameId);
    const resultRows = db.prepare('SELECT turn FROM turn_results WHERE game_id = ?').all(gameId);
    expect(actionRows).toHaveLength(0);
    expect(resultRows).toHaveLength(1);
    expect(resultRows[0].turn).toBe(1);
    expect(session.canRewind()).toBe(true);

    jumpMode = 'normal';
  });

  it('атомарная отправка черновика заменяет устаревшую серверную очередь', async () => {
    jumpMode = 'quiet';
    converterCalls = 0;
    jumpCalls = 0;
    const { gameId, session } = createGame();
    session.queueAction('Старое удалённое действие');

    const execution = await session.processTimeSkip(14, [
      'Укрепить промышленность',
      'Перебросить резервы к границе',
    ]);

    expect(execution!.actions.map((a: any) => a.text)).toEqual([
      'Укрепить промышленность',
      'Перебросить резервы к границе',
    ]);
    expect(converterCalls).toBe(1);
    expect(jumpCalls).toBe(1);
    expect(session.getCurrentDate()).toBe('1951-01-15');
    const rows = db.prepare('SELECT text FROM actions WHERE game_id = ? ORDER BY created_at').all(gameId);
    expect(rows.map((r: any) => r.text)).toEqual([
      'Укрепить промышленность',
      'Перебросить резервы к границе',
    ]);
    jumpMode = 'normal';
  });
});

describe('Этап 2: rewind', () => {
  it('откат возвращает владельцев, дату и ход; повторный откат невозможен', async () => {
    jumpMode = 'normal';
    const { gameId, session } = createGame();
    const dateBefore = session.getCurrentDate();
    const turnBefore = session.getCurrentTurn();

    session.queueAction('Атаковать Польшу');
    await session.processNextAction(30);

    // Ход применился
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
    expect(session.getCurrentDate()).not.toBe(dateBefore);
    expect(session.canRewind()).toBe(true);

    const rewound = session.rewind();
    expect(rewound).not.toBeNull();
    expect(rewound.date).toBe(dateBefore);
    expect(rewound.turn).toBe(turnBefore);
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('POL');
    expect(session.getCurrentDate()).toBe(dateBefore);
    expect(session.getCurrentTurn()).toBe(turnBefore);

    // Записи откаченного хода вычищены из БД
    const actions = db.prepare('SELECT COUNT(*) AS n FROM actions WHERE game_id = ?').get(gameId);
    const results = db.prepare('SELECT COUNT(*) AS n FROM turn_results WHERE game_id = ?').get(gameId);
    expect(actions.n).toBe(0);
    expect(results.n).toBe(0);

    // Снапшот потреблён — второй откат подряд невозможен
    expect(session.canRewind()).toBe(false);
    expect(session.rewind()).toBeNull();
  });
});

describe('Этап 2: Intervene', () => {
  it('обрывает пачку: применяется только первое событие, worldChanges игнорируются, дата — по последнему событию', async () => {
    jumpMode = 'intervene';
    const { session } = createGame();

    // Фейковый SSE-канал: на первом событии жмём Intervene (и включаем паузы между событиями)
    session.setSSEBroadcaster((type: string, data: any) => {
      if (type === 'jump_event' && data.index === 0) session.requestIntervene();
    });

    session.queueAction('Экспансия на запад');
    const action = await session.processNextAction(30);
    expect(action.status).toBe('completed');

    // Первое событие применилось, остальные — нет
    expect(session.getRegion(`${WORLD_ID}_POL`).owner).toBe('DEU');
    expect(session.getRegion(`${WORLD_ID}_CZE`).owner).toBe('CZE');
    expect(session.getRegion(`${WORLD_ID}_FRA`).owner).toBe('FRA');
    // Итоговые worldChanges при Intervene не применяются
    expect(session.getRegion(`${WORLD_ID}_GBR`).owner).toBe('GBR');

    // Дата — по последнему ПРИМЕНЁННОМУ событию, а не +30 дней
    expect(session.getCurrentDate()).toBe('1951-02-01');

    const events = action.result.events as string[];
    expect(events).toContain('ФРГ аннексировала Польшу');
    expect(events).not.toContain('ФРГ аннексировала Францию');
    expect(events.some(e => e.includes('Intervene'))).toBe(true);
    expect(action.result.narration).toContain('Польшу');
    expect(action.result.narration).not.toContain('Чехословакию');
    expect(action.result.narration).not.toContain('Францию');
    expect(session.getResults()[0].narration).toBe(action.result.narration);
    jumpMode = 'normal';
  });
});

describe('Этап 2: auto-jump «к следующему событию»', () => {
  it('отклоняет отсутствие targetDate и не сдвигает дату на год', async () => {
    const { session } = createGame();
    const before = session.getCurrentDate();
    await expect(session.processTimeSkip(0)).rejects.toThrow(/targetDate/);
    expect(session.getCurrentDate()).toBe(before);
    expect(session.getCurrentTurn()).toBe(1);
  });

  it('без приказов игрока дата берётся из targetDate ответа LLM, а не +365 дней', async () => {
    jumpMode = 'auto';
    converterCalls = 0;
    const { session } = createGame();
    const execution = await session.processTimeSkip(0); // jumpDays <= 0 — auto-режим

    expect(execution).not.toBeNull();
    expect(execution!.actions).toHaveLength(0);
    expect(converterCalls).toBe(0);
    expect(session.getCurrentDate()).toBe('1951-03-10');
    jumpMode = 'normal';
  });
});

describe('Этап 2: сложность', () => {
  it('блок сложности доезжает до промпта симуляции', async () => {
    const { session } = createGame('hard');
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Сложность: Сложно');
  });

  it('без явной сложности — Обычная', async () => {
    const { session } = createGame();
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Сложность: Обычная');
  });

  it('мусорная сложность нормализуется в Обычную', async () => {
    const { session } = createGame('impossible-mode');
    session.queueAction('Обычное действие');
    await session.processNextAction(30);
    expect(capturedPrompt).toContain('Сложность: Обычная');
  });
});

describe('Этап 2: консолидация истории', () => {
  it('сжимает старые раунды через LLM и персистит результат; повтор без новых раундов — no-op', async () => {
    const { gameId, session } = createGame();

    // Симулируем 26 прожитых раундов без реальных ходов
    session.currentTurn = 27;
    session.results = Array.from({ length: 26 }, (_, i) => ({
      id: `r${i + 1}`,
      turn: i + 1,
      narration: `Раунд ${i + 1}: что-то произошло`,
      countryResponse: '',
      events: [],
    }));
    session.actions = [
      { id: 'old-action', playerId: 'p', turn: 1, text: 'Старый приказ', createdAt: '1951-01-01' },
      { id: 'new-action', playerId: 'p', turn: 26, text: 'Новый приказ', createdAt: '1952-01-01' },
    ];
    session.consolidatedUpTo = 0;
    session.consolidatedHistory = '';

    consolidationCalls = 0;
    await (session as any).maybeConsolidate();

    expect(consolidationCalls).toBe(1);
    expect(session.consolidatedHistory).toContain('КОНСПЕКТ');
    expect(session.consolidatedUpTo).toBe(16);
    expect(consolidationPrompt).toContain('Раунд 16:');
    expect(consolidationPrompt).not.toContain('Раунд 17:');
    expect(consolidationPrompt).toContain('Приказы игрока: Старый приказ');
    expect(consolidationPrompt).not.toContain('Новый приказ');

    const row = db.prepare('SELECT consolidated_history, consolidated_up_to FROM games WHERE id = ?').get(gameId);
    expect(row.consolidated_history).toContain('КОНСПЕКТ');
    expect(row.consolidated_up_to).toBe(16);

    const vars = new PromptBuilder(session.buildGameData()).buildVariables();
    expect(vars.ALL_EVENTS_WITH_CONSOLIDATION).not.toContain('Раунд 16: что-то произошло');
    expect(vars.ALL_EVENTS_WITH_CONSOLIDATION).toContain('Раунд 17: что-то произошло');
    expect(vars.ALL_EVENTS_WITH_CONSOLIDATION).toContain('Раунд 26: что-то произошло');
    expect(vars.PLAYER_EVERY_ACTION_NOT_PREVIOUS).not.toContain('Старый приказ');
    expect(vars.PLAYER_EVERY_ACTION_NOT_PREVIOUS).toContain('Новый приказ');

    // Новых раундов нет — повторный вызов ничего не делает
    await (session as any).maybeConsolidate();
    expect(consolidationCalls).toBe(1);

    // До следующей консолидации хвост может превышать keepRawTail на chunkSize-1.
    // Все раунды после границы обязаны остаться в промпте, без slice(-tail).
    session.results.push(...Array.from({ length: 4 }, (_, i) => ({
      id: `r${i + 27}`, turn: i + 27, narration: `Раунд ${i + 27}: после саммари`, countryResponse: '', events: [],
    })));
    session.currentTurn = 31;
    const between = new PromptBuilder(session.buildGameData()).buildVariables();
    for (let turn = 17; turn <= 30; turn++) {
      expect(between.ALL_EVENTS_WITH_CONSOLIDATION).toContain(`Раунд ${turn}:`);
    }
  });

  it('до startRound консолидация не запускается', async () => {
    const { session } = createGame();
    (session as any).currentTurn = 10;
    (session as any).results = Array.from({ length: 9 }, (_, i) => ({
      id: `x${i}`, turn: i + 1, narration: 'n', countryResponse: '', events: [],
    }));
    (session as any).consolidatedUpTo = 0;

    consolidationCalls = 0;
    await (session as any).maybeConsolidate();
    expect(consolidationCalls).toBe(0);
  });
});

describe('Карта: изменения регионов по событиям и дата старта', () => {
  it('jump_event несёт итоговое состояние только изменившихся регионов', async () => {
    jumpMode = 'normal';
    // Отдельный мир: регионы общего WORLD_ID уже изменены предыдущими тестами
    const repos = await import('../src/repositories');
    const worldId = 'stage2_map_world';
    repos.worldRepository.createWithRegions(
      { id: worldId, name: 'Map', description: '', startDate: '1951-01-01', basePrompt: '', historicalAccuracy: 0.8 },
      [
        { id: `${worldId}_DEU`, name: 'ФРГ', color: '#FF0000', owner: 'DEU', flag: 'DEU' },
        { id: `${worldId}_POL`, name: 'Польша', color: '#00FF00', owner: 'POL', flag: 'POL' },
        { id: `${worldId}_FRA`, name: 'Франция', color: '#FFFF00', owner: 'FRA', flag: 'FRA' },
      ],
    );
    const { session } = getSessionRegistry().createSession(worldId, 'Player', `${worldId}_DEU`, '#FF0000');
    const jumpEvents: any[] = [];
    session.setSSEBroadcaster((type: string, data: any) => {
      if (type === 'jump_event') jumpEvents.push(data);
    });

    session.queueAction('Наступление на восток');
    await session.processNextAction(30);

    expect(jumpEvents).toHaveLength(1);
    const changed = jumpEvents[0].changedRegions;
    expect(changed).toEqual([
      expect.objectContaining({ id: 'stage2_map_world_POL', owner: 'DEU' }),
    ]);
  });

  it('новая игра сразу получает дату старта мира, а не дефолт схемы', async () => {
    const repos = await import('../src/repositories');
    const worldId = 'stage2_world_2033';
    repos.worldRepository.createWithRegions(
      { id: worldId, name: 'Modern', description: '', startDate: '2033-08-20', basePrompt: '', historicalAccuracy: 0.8 },
      [{ id: `${worldId}_UKR`, name: 'Украина', color: '#FFD700', owner: 'UKR', flag: 'UKR' }],
    );
    const { gameId } = getSessionRegistry().createSession(worldId, 'Player', `${worldId}_UKR`, '#FF0000');
    expect(repos.gameRepository.findById(gameId).current_date).toBe('2033-08-20');
  });
});
