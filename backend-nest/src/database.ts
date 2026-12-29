/**
 * Open-Pax — Database
 * ====================
 * SQLite database initialization.
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

// DB path can be overridden for tests (vitest sets OPEN_PAX_DB_PATH to a temp file)
const DB_PATH = process.env.OPEN_PAX_DB_PATH || path.join(process.cwd(), 'data', 'open-pax.db');

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(DB_PATH);

// Enable foreign keys
db.pragma('foreign_keys = ON');

// ==============================================================================
// Schema
// ==============================================================================
// Старые БД могут содержать таблицы и колонки удалённых механик (maps, chats,
// chat_messages, country_relationships; world_regions.population/gdp/
// military_power/svg_path) — код их не читает и не пишет.

export function initDatabase() {
  // Worlds table
  db.exec(`
    CREATE TABLE IF NOT EXISTS worlds (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      start_date TEXT DEFAULT '1951-01-01',
      base_prompt TEXT DEFAULT 'Альтернативная история',
      historical_accuracy REAL DEFAULT 0.8,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migration (Этап 5): кастомные правила симуляции пресета (rules.md),
  // сохранённые с миром при генерации из пресет-пакета
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN simulation_rules TEXT DEFAULT NULL");
    console.log('[Migration] Added simulation_rules to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration: переопределённые промпты ИИ мира (секция "prompts" пресета,
  // JSON-объект {"<механика>": "<текст>"}); NULL — дефолтные промпты
  try {
    db.exec("ALTER TABLE worlds ADD COLUMN prompts TEXT DEFAULT NULL");
    console.log('[Migration] Added prompts to worlds');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Regions table (world regions)
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_regions (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      name TEXT NOT NULL,
      geojson TEXT,
      color TEXT DEFAULT '#888888',
      owner TEXT DEFAULT 'neutral',
      borders TEXT DEFAULT '[]',
      objects TEXT DEFAULT '[]',
      status TEXT DEFAULT 'active',
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    )
  `);

  // Migration: Add geojson column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN geojson TEXT");
    console.log('[Migration] Added geojson column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore "duplicate column" errors or "no such column" - column already exists
      console.log('[Migration] geojson column check:', e.message);
    }
  }

  // Migration: Add metadata column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN metadata TEXT");
    console.log('[Migration] Added metadata column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore duplicate / no-such-column errors
    }
  }

  // Migration: Add flag column to world_regions if it doesn't exist
  try {
    db.exec("ALTER TABLE world_regions ADD COLUMN flag TEXT");
    console.log('[Migration] Added flag column to world_regions');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Ignore duplicate / no-such-column errors
    }
  }

  // Migration: unified polity-id convention. Region owner is the polity id
  // itself (template worlds: country code like 'USA', stored in `flag`;
  // custom-map worlds keep their 'player' / 'ai-N' ids, which are valid
  // polity ids as-is). Previously owners were 'player' / 'ai-USA'.
  db.exec(`
    UPDATE world_regions SET owner = flag
    WHERE flag IS NOT NULL AND flag != '' AND (owner = 'player' OR owner LIKE 'ai-%')
  `);

  // Games table
  db.exec(`
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      world_id TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      hidden INTEGER NOT NULL DEFAULT 0,
      current_turn INTEGER DEFAULT 1,
      current_date TEXT DEFAULT '1951-01-01',
      max_turns INTEGER DEFAULT 100,
      status TEXT DEFAULT 'playing',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (world_id) REFERENCES worlds(id) ON DELETE CASCADE
    )
  `);

  // Migration: Add current_date to games table if it doesn't exist
  try {
    db.exec("ALTER TABLE games ADD COLUMN current_date TEXT DEFAULT '1951-01-01'");
    console.log('[Migration] Added current_date to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      console.log('[Migration] current_date column check:', e.message);
    }
  }

  // Games Hub: отображаемое имя и скрытие кампании. Значения по умолчанию
  // позволяют открыть старую БД без пересоздания таблицы games.
  try {
    db.exec("ALTER TABLE games ADD COLUMN name TEXT NOT NULL DEFAULT ''");
    console.log('[Migration] Added name to games');
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes('duplicate column name')) throw e;
  }
  try {
    db.exec('ALTER TABLE games ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
    console.log('[Migration] Added hidden to games');
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes('duplicate column name')) throw e;
  }

  // Старые кампании получают имя мира; повторы нумеруются в порядке создания.
  const gamesForNaming = db.prepare(`
    SELECT g.id, g.name, w.name AS world_name
    FROM games g LEFT JOIN worlds w ON w.id = g.world_id
    ORDER BY g.created_at, g.rowid
  `).all() as { id: string; name: string | null; world_name: string | null }[];
  const usedGameNames = new Set(
    gamesForNaming.map(game => game.name?.trim()).filter((name): name is string => !!name),
  );
  const setGameName = db.prepare('UPDATE games SET name = ? WHERE id = ?');
  for (const game of gamesForNaming) {
    if (game.name?.trim()) continue;
    const base = game.world_name?.trim() || 'Новая игра';
    let name = base;
    let suffix = 2;
    while (usedGameNames.has(name)) name = `${base} (${suffix++})`;
    usedGameNames.add(name);
    setGameName.run(name, game.id);
  }

  // Migration (Этап 2): сложность игры (story/easy/normal/hard/very_hard)
  try {
    db.exec("ALTER TABLE games ADD COLUMN difficulty TEXT DEFAULT 'normal'");
    console.log('[Migration] Added difficulty to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Migration (Этап 2): консолидированная история + до какого раунда она покрывает
  try {
    db.exec("ALTER TABLE games ADD COLUMN consolidated_history TEXT DEFAULT ''");
    db.exec("ALTER TABLE games ADD COLUMN consolidated_up_to INTEGER DEFAULT 0");
    console.log('[Migration] Added consolidation columns to games');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name')) { /* уже есть */ }
  }

  // Players table
  db.exec(`
    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      name TEXT NOT NULL,
      region_id TEXT NOT NULL,
      color TEXT DEFAULT '#FF0000',
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Migration: players.polity_id — the polity the player controls.
  // Needed because region owners change hands (conquest), so the player's
  // polity cannot be derived from region ownership after the fact.
  try {
    db.exec("ALTER TABLE players ADD COLUMN polity_id TEXT");
    console.log('[Migration] Added polity_id to players');
  } catch (e: any) {
    if (!e.message.includes('duplicate column name') && !e.message.includes('no such column')) {
      // Column already exists
    }
  }
  // Backfill polity_id for existing players from their home region's owner.
  db.exec(`
    UPDATE players SET polity_id = (
      SELECT wr.owner FROM world_regions wr
      JOIN games g ON g.world_id = wr.world_id
      WHERE wr.id = players.region_id AND g.id = players.game_id
    )
    WHERE polity_id IS NULL
  `);

  // Actions table
  db.exec(`
    CREATE TABLE IF NOT EXISTS actions (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Turn results table
  db.exec(`
    CREATE TABLE IF NOT EXISTS turn_results (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      turn INTEGER NOT NULL,
      narration TEXT,
      country_response TEXT,
      events TEXT DEFAULT '[]',
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS saves (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      name TEXT NOT NULL,
      current_turn INTEGER DEFAULT 1,
      current_date TEXT DEFAULT '1951-01-01',
      data TEXT,
      saved_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);

  // Migration: Add current_turn and current_date if they don't exist
  try {
    db.exec("ALTER TABLE saves ADD COLUMN current_turn INTEGER DEFAULT 1");
    console.log('[Migration] Added current_turn to saves');
  } catch (e: any) {
    if (!e.message.includes('duplicate column')) {
      // Column might already exist or SQLite version doesn't support this
    }
  }
  try {
    db.exec("ALTER TABLE saves ADD COLUMN current_date TEXT DEFAULT '1951-01-01'");
    console.log('[Migration] Added current_date to saves');
  } catch (e: any) {
    if (!e.message.includes('duplicate column')) {
      // Column might already exist
    }
  }

  // Реестр государств мира: имя, цвет, флаг. Регион хранит только owner =
  // id государства. Старые миры без строк здесь выводят государства из регионов.
  db.exec(`
    CREATE TABLE IF NOT EXISTS world_polities (
      world_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      flag TEXT,
      metadata TEXT,
      PRIMARY KEY (world_id, id)
    )
  `);

  // Настройки приложения (key → JSON), в т.ч. подключение к LLM из UI
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Журнал LLM-вызовов: токены, латентность, оценка стоимости.
  // Без FK на games — история расходов переживает удаление игры.
  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      game_id TEXT,
      mechanic TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cached_input_tokens INTEGER DEFAULT 0,
      estimated INTEGER DEFAULT 0,
      cache_hit INTEGER DEFAULT 0,
      latency_ms INTEGER,
      ok INTEGER DEFAULT 1,
      error TEXT,
      cost_usd REAL
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_llm_calls_game ON llm_calls(game_id)`);

  // Дипломатические переписки. Отдельные имена таблиц не конфликтуют с
  // возможными legacy-таблицами chats/chat_messages в старых БД.
  db.exec(`
    CREATE TABLE IF NOT EXISTS diplomatic_chats (
      id TEXT PRIMARY KEY,
      game_id TEXT NOT NULL,
      title TEXT NOT NULL,
      participant_ids TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS diplomatic_messages (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('player', 'polity')),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (chat_id) REFERENCES diplomatic_chats(id) ON DELETE CASCADE
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_diplomatic_chats_game ON diplomatic_chats(game_id, updated_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_diplomatic_messages_chat ON diplomatic_messages(chat_id)`);

  console.log('✅ Database initialized');
}

export default db;
