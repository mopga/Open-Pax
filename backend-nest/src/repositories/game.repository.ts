/**
 * Open-Pax — Game Repository
 * ==========================
 */

import db from '../database';
import { worldRepository } from './world.repository';

export interface PlayerRecord {
  id: string;
  name: string;
  regionId: string;
  color: string;
  polityId?: string;
}

/** Имя кампании уникально в списке Games Hub; повторы получают суффикс (2), (3), … */
export function nextGameName(baseName: string): string {
  const rows = db.prepare('SELECT name FROM games WHERE name IS NOT NULL').all() as { name: string }[];
  const usedNames = new Set(rows.map(row => row.name));
  const base = baseName.trim() || 'Новая игра';
  let name = base;
  let suffix = 2;
  while (usedNames.has(name)) name = `${base} (${suffix++})`;
  return name;
}

export const gameRepository = {
  create: (game: { id: string; worldId: string; name?: string; currentTurn?: number; maxTurns?: number; status?: string; difficulty?: string; currentDate?: string }) => {
    // current_date = дата старта мира: иначе до первого хода (и после рестарта
    // сервера) действовал DEFAULT '1951-01-01' из схемы
    const world = db.prepare('SELECT name FROM worlds WHERE id = ?').get(game.worldId) as { name: string } | undefined;
    const name = nextGameName(game.name ?? world?.name ?? 'Новая игра');
    const stmt = db.prepare(`
      INSERT INTO games (id, world_id, name, current_turn, max_turns, status, difficulty, current_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, (SELECT start_date FROM worlds WHERE id = ?), '1951-01-01'))
    `);
    stmt.run(
      game.id,
      game.worldId,
      name,
      game.currentTurn || 1,
      game.maxTurns || 100,
      game.status || 'playing',
      game.difficulty || 'normal',
      game.currentDate ?? null,
      game.worldId
    );
    return game;
  },

  findById: (id: string) => {
    const stmt = db.prepare('SELECT * FROM games WHERE id = ?');
    const row = stmt.get(id) as any;
    if (!row) return null;

    const world = worldRepository.findById(row.world_id);
    const players = gameRepository.getPlayers(id);

    return {
      ...row,
      world,
      players,
    };
  },

  getPlayers: (gameId: string): PlayerRecord[] => {
    const stmt = db.prepare('SELECT * FROM players WHERE game_id = ?');
    const rows = stmt.all(gameId) as any[];
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      regionId: row.region_id,
      color: row.color,
      polityId: row.polity_id || undefined,
    }));
  },

  addPlayer: (player: { id: string; gameId: string; name: string; regionId: string; color?: string; polityId?: string }) => {
    const stmt = db.prepare(`
      INSERT INTO players (id, game_id, name, region_id, color, polity_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(player.id, player.gameId, player.name, player.regionId, player.color || '#FF0000', player.polityId || null);
    return player;
  },

  addAction: (action: { id: string; gameId: string; playerId: string; turn: number; text: string; createdAt?: string }) => {
    const stmt = db.prepare(`
      INSERT INTO actions (id, game_id, player_id, turn, text, created_at)
      VALUES (?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))
    `);
    stmt.run(action.id, action.gameId, action.playerId, action.turn, action.text, action.createdAt ?? null);
    return action;
  },

  addTurnResult: (result: { id: string; gameId: string; turn: number; narration: string; countryResponse: string; events?: string[] }) => {
    const stmt = db.prepare(`
      INSERT INTO turn_results (id, game_id, turn, narration, country_response, events)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      result.id,
      result.gameId,
      result.turn,
      result.narration,
      result.countryResponse,
      JSON.stringify(result.events || [])
    );
    return result;
  },

  updateTurn: (gameId: string, turn: number) => {
    const stmt = db.prepare('UPDATE games SET current_turn = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(turn, gameId);
  },

  updateDate: (gameId: string, date: string) => {
    const stmt = db.prepare('UPDATE games SET current_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(date, gameId);
  },

  /**
   * Combined update for turn and date in a single statement
   */
  updateTurnAndDate: (gameId: string, turn: number, date: string) => {
    const stmt = db.prepare('UPDATE games SET current_turn = ?, current_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(turn, date, gameId);
  },

  /** Этап 2: сохранить консолидированную историю (саммари старых раундов). */
  updateConsolidation: (gameId: string, history: string, upToTurn: number) => {
    const stmt = db.prepare('UPDATE games SET consolidated_history = ?, consolidated_up_to = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
    stmt.run(history, upToTurn, gameId);
  },

  /** Приказы игры по порядку ходов — история для LLM после рестарта сервера */
  getActions: (gameId: string): { id: string; playerId: string; turn: number; text: string; createdAt: string }[] => {
    const rows = db.prepare('SELECT * FROM actions WHERE game_id = ? ORDER BY turn, rowid').all(gameId) as any[];
    return rows.map(r => ({ id: r.id, playerId: r.player_id, turn: r.turn, text: r.text, createdAt: r.created_at }));
  },

  /** Итоги ходов игры по порядку */
  getTurnResults: (gameId: string): { id: string; turn: number; narration: string; countryResponse: string; events: string[] }[] => {
    const rows = db.prepare('SELECT * FROM turn_results WHERE game_id = ? ORDER BY turn').all(gameId) as any[];
    return rows.map(r => ({
      id: r.id,
      turn: r.turn,
      narration: r.narration ?? '',
      countryResponse: r.country_response ?? '',
      events: (() => { try { return JSON.parse(r.events || '[]'); } catch { return []; } })(),
    }));
  },

  /** Заменить историю игры (загрузка сейва из другой ветки времени) */
  replaceHistory: (
    gameId: string,
    actions: { id: string; playerId: string; turn: number; text: string }[],
    results: { id: string; turn: number; narration: string; countryResponse: string; events: string[] }[],
  ) => {
    db.transaction(() => {
      db.prepare('DELETE FROM actions WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM turn_results WHERE game_id = ?').run(gameId);
      const playerIds = new Set(gameRepository.getPlayers(gameId).map(player => player.id));
      const onlyPlayerId = playerIds.size === 1 ? playerIds.values().next().value : undefined;
      for (const a of actions) {
        const playerId = playerIds.has(a.playerId) ? a.playerId : onlyPlayerId;
        if (!playerId) throw new Error(`Cannot restore action owner: ${a.playerId}`);
        gameRepository.addAction({ ...a, gameId, playerId });
      }
      for (const r of results) gameRepository.addTurnResult({ ...r, gameId });
    })();
  },

};
