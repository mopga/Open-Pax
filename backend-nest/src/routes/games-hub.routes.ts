import { Router, type Response } from 'express';
import { SessionBusyError } from '../game-session';
import { gamesHubRepository } from '../repositories/games-hub.repository';
import { getSessionRegistry } from '../session-registry';

export const gamesHubRouter = Router();

function respondError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof SessionBusyError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error('[Games Hub]', error);
  res.status(500).json({ error: fallback });
}

gamesHubRouter.get('/', (_req, res) => {
  try {
    res.json({ games: gamesHubRepository.list() });
  } catch (error) {
    respondError(res, error, 'Не удалось получить список игр');
  }
});

gamesHubRouter.patch('/:id', (req, res) => {
  const body: unknown = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Тело запроса должно быть объектом с полем name или hidden' });
    return;
  }

  const rawName = 'name' in body ? body.name : undefined;
  const rawHidden = 'hidden' in body ? body.hidden : undefined;
  if (rawName === undefined && rawHidden === undefined) {
    res.status(400).json({ error: 'Укажите хотя бы одно поле: name или hidden' });
    return;
  }
  if (rawName !== undefined && typeof rawName !== 'string') {
    res.status(400).json({ error: 'name должно быть строкой длиной от 1 до 120 символов' });
    return;
  }
  const name = typeof rawName === 'string' ? rawName.trim() : undefined;
  if (name !== undefined && (name.length < 1 || name.length > 120)) {
    res.status(400).json({ error: 'name должно содержать от 1 до 120 символов после trim' });
    return;
  }
  if (rawHidden !== undefined && typeof rawHidden !== 'boolean') {
    res.status(400).json({ error: 'hidden должно быть boolean' });
    return;
  }

  try {
    const game = gamesHubRepository.update(req.params.id, {
      ...(name !== undefined ? { name } : {}),
      ...(rawHidden !== undefined ? { hidden: rawHidden } : {}),
    });
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    res.json({ game });
  } catch (error) {
    respondError(res, error, 'Не удалось изменить игру');
  }
});

gamesHubRouter.post('/:id/duplicate', (req, res) => {
  try {
    getSessionRegistry().getSession(req.params.id)?.assertIdle();
    const gameId = gamesHubRepository.duplicate(req.params.id);
    if (!gameId) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }

    // Проверяем штатное восстановление уже после commit; LLM здесь не вызывается.
    getSessionRegistry().getSessionOrThrow(gameId);
    res.json({ gameId });
  } catch (error) {
    respondError(res, error, 'Не удалось скопировать игру');
  }
});

gamesHubRouter.delete('/:id', (req, res) => {
  try {
    getSessionRegistry().getSession(req.params.id)?.assertIdle();
    if (!gamesHubRepository.delete(req.params.id)) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }
    getSessionRegistry().removeSession(req.params.id);
    res.json({ ok: true });
  } catch (error) {
    respondError(res, error, 'Не удалось удалить игру');
  }
});
