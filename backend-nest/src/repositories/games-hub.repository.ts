import db from '../database';
import { shortId } from '../utils/short-id';
import { gameRepository } from './game.repository';

export interface GameSummary {
  id: string;
  name: string;
  worldId: string;
  worldName: string;
  currentTurn: number;
  currentDate: string;
  difficulty: string;
  status: string;
  hidden: boolean;
  updatedAt: string;
  playerPolityId?: string;
  playerName?: string;
  playerColor?: string;
}

interface GameRow {
  id: string;
  world_id: string;
  name: string | null;
  current_turn: number;
  current_date: string;
  max_turns: number;
  status: string;
  hidden: number;
  difficulty: string;
  consolidated_history: string | null;
  consolidated_up_to: number | null;
}

interface GameSummaryRow extends GameRow {
  updated_at: string;
  world_name: string;
  player_polity_id: string | null;
  player_name: string | null;
  player_color: string | null;
}

interface RegionRow {
  id: string;
  name: string;
  geojson: string | null;
  color: string;
  owner: string;
  borders: string | null;
  objects: string | null;
  status: string;
  metadata: string | null;
  flag: string | null;
}

interface PlayerRow {
  id: string;
  name: string;
  region_id: string;
  color: string;
  polity_id: string | null;
}

interface ActionRow {
  player_id: string;
  turn: number;
  text: string;
  created_at: string | null;
}

interface TurnResultRow {
  turn: number;
  narration: string | null;
  country_response: string | null;
  events: string | null;
}

interface ChatRow {
  id: string;
  title: string;
  participant_ids: string;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  chat_id: string;
  sender_id: string;
  sender_name: string;
  role: 'player' | 'polity';
  content: string;
  created_at: string;
}

const summarySelect = `
  SELECT g.*, w.name AS world_name,
    p.polity_id AS player_polity_id, p.name AS player_name, p.color AS player_color
  FROM games g
  JOIN worlds w ON w.id = g.world_id
  LEFT JOIN players p ON p.id = (
    SELECT p2.id FROM players p2 WHERE p2.game_id = g.id ORDER BY p2.rowid LIMIT 1
  )
`;

function toSummary(row: GameSummaryRow): GameSummary {
  return {
    id: row.id,
    name: row.name?.trim() || row.world_name,
    worldId: row.world_id,
    worldName: row.world_name,
    currentTurn: row.current_turn,
    currentDate: row.current_date,
    difficulty: row.difficulty,
    status: row.status,
    hidden: Boolean(row.hidden),
    updatedAt: row.updated_at,
    playerPolityId: row.player_polity_id ?? undefined,
    playerName: row.player_name ?? undefined,
    playerColor: row.player_color ?? undefined,
  };
}

function remapBorders(raw: string | null, regionIds: Map<string, string>): string {
  const parsed: unknown = JSON.parse(raw || '[]');
  if (!Array.isArray(parsed)) return '[]';
  return JSON.stringify(parsed.map(id => typeof id === 'string' ? (regionIds.get(id) ?? id) : id));
}

export const gamesHubRepository = {
  list(): GameSummary[] {
    const rows = db.prepare(`
      ${summarySelect}
      ORDER BY g.updated_at DESC, g.created_at DESC, g.rowid DESC
    `).all() as GameSummaryRow[];
    return rows.map(toSummary);
  },

  findById(gameId: string): GameSummary | null {
    const row = db.prepare(`${summarySelect} WHERE g.id = ?`).get(gameId) as GameSummaryRow | undefined;
    return row ? toSummary(row) : null;
  },

  update(gameId: string, updates: { name?: string; hidden?: boolean }): GameSummary | null {
    const result = db.prepare(`
      UPDATE games SET
        name = COALESCE(?, name),
        hidden = COALESCE(?, hidden),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      updates.name ?? null,
      updates.hidden === undefined ? null : Number(updates.hidden),
      gameId,
    );
    return result.changes > 0 ? this.findById(gameId) : null;
  },

  /** Полный независимый снапшот текущего состояния; ручные saves намеренно не копируются. */
  duplicate(gameId: string): string | null {
    return db.transaction(() => {
      const source = db.prepare('SELECT * FROM games WHERE id = ?').get(gameId) as GameRow | undefined;
      if (!source) return null;
      const sourceWorld = db.prepare('SELECT name FROM worlds WHERE id = ?').get(source.world_id) as { name: string } | undefined;
      if (!sourceWorld) throw new Error('Source world not found');

      const newWorldId = shortId();
      const newGameId = shortId();
      db.prepare(`
        INSERT INTO worlds (
          id, name, description, start_date, base_prompt, historical_accuracy,
          created_at, updated_at, simulation_rules, prompts
        )
        SELECT ?, name, description, start_date, base_prompt, historical_accuracy,
          CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, simulation_rules, prompts
        FROM worlds WHERE id = ?
      `).run(newWorldId, source.world_id);
      db.prepare(`
        INSERT INTO world_polities (world_id, id, name, color, flag, metadata)
        SELECT ?, id, name, color, flag, metadata FROM world_polities WHERE world_id = ?
      `).run(newWorldId, source.world_id);

      gameRepository.create({
        id: newGameId,
        worldId: newWorldId,
        name: source.name || sourceWorld.name,
        currentTurn: source.current_turn,
        currentDate: source.current_date,
        maxTurns: source.max_turns,
        status: source.status,
        difficulty: source.difficulty,
      });
      db.prepare(`
        UPDATE games SET consolidated_history = ?, consolidated_up_to = ? WHERE id = ?
      `).run(source.consolidated_history ?? '', source.consolidated_up_to ?? 0, newGameId);

      const regions = db.prepare(
        'SELECT * FROM world_regions WHERE world_id = ? ORDER BY rowid',
      ).all(source.world_id) as RegionRow[];
      const regionIds = new Map<string, string>();
      const allocatedRegionIds = new Set<string>();
      const regionIdExists = db.prepare('SELECT 1 FROM world_regions WHERE id = ?');
      for (const region of regions) {
        let id = shortId();
        while (regionIdExists.get(id) || allocatedRegionIds.has(id)) id = shortId();
        allocatedRegionIds.add(id);
        regionIds.set(region.id, id);
      }
      const insertRegion = db.prepare(`
        INSERT INTO world_regions (
          id, world_id, name, geojson, color, owner, borders, objects, status, metadata, flag
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const region of regions) {
        insertRegion.run(
          regionIds.get(region.id)!, newWorldId, region.name, region.geojson, region.color,
          region.owner, remapBorders(region.borders, regionIds), region.objects ?? '[]',
          region.status, region.metadata, region.flag,
        );
      }

      const players = db.prepare('SELECT * FROM players WHERE game_id = ? ORDER BY rowid').all(gameId) as PlayerRow[];
      const playerIds = new Map<string, string>();
      const insertPlayer = db.prepare(`
        INSERT INTO players (id, game_id, name, region_id, color, polity_id) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const player of players) {
        const id = shortId();
        playerIds.set(player.id, id);
        insertPlayer.run(
          id, newGameId, player.name, regionIds.get(player.region_id)!,
          player.color, player.polity_id,
        );
      }

      const actions = db.prepare('SELECT * FROM actions WHERE game_id = ? ORDER BY rowid').all(gameId) as ActionRow[];
      const insertAction = db.prepare(`
        INSERT INTO actions (id, game_id, player_id, turn, text, created_at) VALUES (?, ?, ?, ?, ?, ?)
      `);
      const onlyPlayerId = playerIds.size === 1 ? playerIds.values().next().value : undefined;
      for (const action of actions) {
        // Старые saves могли оставить player_id прежнего воплощения игрока.
        const playerId = playerIds.get(action.player_id) ?? onlyPlayerId;
        if (!playerId) throw new Error(`Cannot duplicate action owner: ${action.player_id}`);
        insertAction.run(
          shortId(), newGameId, playerId,
          action.turn, action.text, action.created_at,
        );
      }

      const results = db.prepare('SELECT * FROM turn_results WHERE game_id = ? ORDER BY rowid').all(gameId) as TurnResultRow[];
      const insertResult = db.prepare(`
        INSERT INTO turn_results (id, game_id, turn, narration, country_response, events) VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const result of results) {
        insertResult.run(
          shortId(), newGameId, result.turn, result.narration, result.country_response, result.events ?? '[]',
        );
      }

      const chats = db.prepare('SELECT * FROM diplomatic_chats WHERE game_id = ? ORDER BY rowid').all(gameId) as ChatRow[];
      const chatIds = new Map<string, string>();
      const insertChat = db.prepare(`
        INSERT INTO diplomatic_chats (id, game_id, title, participant_ids, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const chat of chats) {
        const id = shortId();
        chatIds.set(chat.id, id);
        insertChat.run(id, newGameId, chat.title, chat.participant_ids, chat.created_at, chat.updated_at);
      }

      const messages = db.prepare(`
        SELECT m.* FROM diplomatic_messages m
        JOIN diplomatic_chats c ON c.id = m.chat_id
        WHERE c.game_id = ? ORDER BY m.rowid
      `).all(gameId) as MessageRow[];
      const insertMessage = db.prepare(`
        INSERT INTO diplomatic_messages (id, chat_id, sender_id, sender_name, role, content, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const message of messages) {
        insertMessage.run(
          shortId(), chatIds.get(message.chat_id)!,
          playerIds.get(message.sender_id) ?? message.sender_id,
          message.sender_name, message.role, message.content, message.created_at,
        );
      }

      return newGameId;
    })();
  },

  delete(gameId: string): boolean {
    return db.transaction(() => {
      const game = db.prepare('SELECT world_id FROM games WHERE id = ?').get(gameId) as { world_id: string } | undefined;
      if (!game) return false;

      db.prepare('DELETE FROM saves WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM actions WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM turn_results WHERE game_id = ?').run(gameId);
      db.prepare(`
        DELETE FROM diplomatic_messages WHERE chat_id IN (
          SELECT id FROM diplomatic_chats WHERE game_id = ?
        )
      `).run(gameId);
      db.prepare('DELETE FROM diplomatic_chats WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM players WHERE game_id = ?').run(gameId);
      db.prepare('DELETE FROM games WHERE id = ?').run(gameId);

      const remaining = db.prepare('SELECT 1 FROM games WHERE world_id = ? LIMIT 1').get(game.world_id);
      if (!remaining) {
        // У world_polities намеренно нет FK — очищаем реестр вручную.
        db.prepare('DELETE FROM world_polities WHERE world_id = ?').run(game.world_id);
        db.prepare('DELETE FROM worlds WHERE id = ?').run(game.world_id);
      }
      return true;
    })();
  },
};
