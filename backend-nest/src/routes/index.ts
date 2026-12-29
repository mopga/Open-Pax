/**
 * Open-Pax — Routes Index
 * =======================
 * Combines all Express routers into a single export.
 */

import { Router } from 'express';
import { healthRouter } from './health.routes';
import { templatesRouter } from './templates.routes';
import { presetsRouter } from './presets.routes';
import { worldsRouter } from './worlds.routes';
import { gamesRouter } from './games.routes';
import { gamesHubRouter } from './games-hub.routes';
import { savesRouter } from './saves.routes';
import { geoRouter } from './geo.routes';
import { settingsRouter } from './settings.routes';
import { usageRouter } from './usage.routes';
import { chatsRouter } from './chats.routes';

export { healthRouter, templatesRouter, presetsRouter, worldsRouter, gamesRouter, gamesHubRouter, savesRouter, geoRouter, settingsRouter, usageRouter, chatsRouter };

// Combined router for mounting all routes
export function registerRoutes(app: Router): void {
  // Health check
  app.use('/health', healthRouter);

  // API routes
  app.use('/api/templates', templatesRouter);
  // Этап 5: импорт/экспорт пресет-пакетов zip — после templatesRouter
  // (пути не пересекаются: у templatesRouter только '/' и '/:id')
  app.use('/api/templates', presetsRouter);
  app.use('/api/worlds', worldsRouter);
  // Hub обрабатывает GET/PATCH/DELETE и duplicate до legacy gamesRouter;
  // POST / остаётся в legacy router и создаёт игру через SessionRegistry.
  app.use('/api/games', gamesHubRouter);
  app.use('/api/games', gamesRouter);
  app.use('/api/games', chatsRouter);
  // Расход токенов по игре (тот же префикс, путь /:id/usage)
  app.use('/api/games', usageRouter);
  app.use('/api/saves', savesRouter);
  // Настройки модели из UI: свой ключ / подписка / локальный сервер
  app.use('/api/settings', settingsRouter);
  // Этап 4: статичные геоданные Natural Earth
  app.use('/api/geo', geoRouter);
}
