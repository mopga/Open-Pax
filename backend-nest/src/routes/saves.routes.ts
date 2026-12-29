/**
 * Open-Pax — Saves Routes
 * =======================
 */

import { Router } from 'express';
import db from '../database';
import { getSessionRegistry } from '../session-registry';
import { SessionBusyError } from '../game-session';

export const savesRouter = Router();

savesRouter.get('/', (_req, res) => {
  // NB: [current_date] в квадратных скобках — голое имя колонки current_date
  // в select-списке SQLite вычисляется как ключевое слово CURRENT_DATE
  // (сегодняшняя дата), а не как колонка!
  const stmt = db.prepare("SELECT id, game_id, name, current_turn, [current_date], saved_at FROM saves WHERE name <> '__rewind__' ORDER BY saved_at DESC");
  const saves = stmt.all();
  res.json({ saves });
});

savesRouter.post('/:id/load', (req, res) => {
  const saveId = req.params.id;

  try {
    const session = getSessionRegistry().loadSavedGame(saveId);
    if (!session) {
      res.status(404).json({ error: 'Save not found' });
      return;
    }

    console.log('[LOAD] Game loaded:', saveId);
    res.json({
      game_id: session.id,
      currentTurn: session.getCurrentTurn(),
      currentDate: session.getCurrentDate(),
    });
  } catch (e) {
    console.error('[LOAD] Error:', e);
    if (e instanceof SessionBusyError) res.status(409).json({ error: e.message });
    else res.status(500).json({ error: 'Failed to load game' });
  }
});
