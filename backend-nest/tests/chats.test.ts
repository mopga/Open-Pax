import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import express from 'express';
import db, { initDatabase } from '../src/database';
import { gamesHubRouter } from '../src/routes/games-hub.routes';
import { gameRepository, worldRepository } from '../src/repositories';
import { chatRepository } from '../src/repositories/chat.repository';
import { chatService } from '../src/services/chat.service';
import { getSessionRegistry, initSessionRegistry } from '../src/session-registry';
import type { LLMRouter } from '../src/llm';
import type { SessionRegistry } from '../src/session-registry';
import type { GameSession } from '../src/game-session';

// vi.hoisted задаёт путь БД до инициализации статически импортированной database.ts.
const TEST_DB = vi.hoisted(() => {
  const file = `${process.env.TEMP ?? '/tmp'}/open-pax-chats-${process.pid}-${Date.now()}.db`;
  process.env.OPEN_PAX_DB_PATH = file;
  return file;
});

let registry: SessionRegistry;
let session: GameSession;
let gameId: string;
let jumpPrompt = '';
let failAdvisor = false;

const hubApp = express();
hubApp.use(express.json());
hubApp.use('/api/games', gamesHubRouter);

// Тестовый двойник на границе LLMRouter; реальные HTTP и модель не нужны.
const stubProvider = {
  consolidation: { startRound: 25, chunkSize: 5, keepRawTail: 10 },
  async generate(mechanic: string, system: string, user: string) {
    if (mechanic === 'advisor') {
      if (failAdvisor) throw new Error('test advisor outage');
      return { content: 'Принимаем предложение при условии взаимных гарантий.' };
    }
    if (mechanic === 'converter') {
      return { content: JSON.stringify({ type: 'action', text: 'Подготовить совместные гарантии' }) };
    }
    return { content: 'OK' };
  },
  async stream(mechanic: string, system: string, user: string, onToken: (chars: number) => void) {
    jumpPrompt = `${system}\n${user}`;
    const content = JSON.stringify({
      events: [],
      narration: 'Дипломатические договорённости учтены миром.',
      worldChanges: { regionOwners: {}, regionColors: {}, newFeatures: [], deletedFeatures: [] },
      voided: [],
    });
    onToken(content.length);
    return { content };
  },
  clearCache() {},
};

beforeAll(async () => {
  initDatabase();
  worldRepository.createWithRegions(
    {
      id: 'chat_world', name: 'Chat World', startDate: '1951-01-01', basePrompt: 'Тестовый лор',
    },
    [
      { id: 'chat_world_DEU', name: 'ФРГ', color: '#ff0000', owner: 'DEU', flag: 'DEU' },
      { id: 'chat_world_POL', name: 'Польша', color: '#00ff00', owner: 'POL', flag: 'POL' },
      { id: 'chat_world_CZE', name: 'Чехословакия', color: '#0000ff', owner: 'CZE', flag: 'CZE' },
    ],
    [
      { id: 'DEU', name: 'ФРГ', color: '#ff0000' },
      { id: 'POL', name: 'Польша', color: '#00ff00' },
      { id: 'CZE', name: 'Чехословакия', color: '#0000ff' },
    ],
  );
  initSessionRegistry(stubProvider as unknown as LLMRouter);
  registry = getSessionRegistry();
  const created = registry.createSession('chat_world', 'Игрок', 'chat_world_DEU');
  gameId = created.gameId;
  session = created.session;
});

afterAll(() => {
  try {
    db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const file = TEST_DB + suffix;
      if (fs.existsSync(file)) fs.rmSync(file);
    }
  } catch {
    // Временная БД в tmp не влияет на другие проверки.
  }
});

describe('дипломатические чаты', () => {
  it('создаёт группу, сохраняет переписку и отвечает от имени политии', async () => {
    const chat = chatService.create(gameId, ['POL', 'CZE']);
    expect(chat.participantIds).toEqual(['POL', 'CZE']);
    const updated = await chatService.postMessage(gameId, chat.id, 'Польша, предлагаю взаимные гарантии границ.');
    expect(updated.messages).toHaveLength(2);
    expect(updated.messages[0]).toMatchObject({ role: 'player', senderId: 'DEU', senderName: 'ФРГ' });
    expect(updated.messages[1]).toMatchObject({ role: 'polity', senderId: 'POL' });
    expect(chatRepository.formatTranscripts(gameId)).toContain('взаимные гарантии границ');
  });

  it('сохраняет сообщение игрока при сбое AI', async () => {
    const chat = chatService.list(gameId)[0];
    failAdvisor = true;
    try {
      await expect(chatService.postMessage(gameId, chat.id, 'Сохраните это предложение')).rejects.toMatchObject({ status: 502 });
    } finally {
      failAdvisor = false;
    }
    const messages = chatRepository.findById(gameId, chat.id)!.messages;
    expect(messages[messages.length - 1]).toMatchObject({ role: 'player', content: 'Сохраните это предложение' });
  });

  it('не допускает загрузку другой ветки и повторную отправку до ответа дипломата', async () => {
    const chat = chatService.list(gameId)[0];
    const { saveId } = session.save('перед переговорами');
    const pending = chatService.speak(gameId, chat.id);
    try {
      expect.soft(() => registry.loadSavedGame(saveId)).toThrow(/занят|обрабатывается/i);
      await expect.soft(chatService.postMessage(gameId, chat.id, 'Дубликат')).rejects.toMatchObject({ status: 409 });
    } finally {
      await pending;
      registry.loadSavedGame(saveId);
    }
    expect(chatService.list(gameId)[0].messages).toEqual(chat.messages);
  });

  it('передаёт переписку в следующий simulation prompt', async () => {
    await session.processTimeSkip(7, ['Закрепить договорённости из переговоров']);
    expect(jumpPrompt).toContain('Сохраните это предложение');
    expect(jumpPrompt).toContain('Принимаем предложение при условии взаимных гарантий');
    expect(session.getCurrentDate()).toBe('1951-01-08');
  });

  it('восстанавливает чаты из сейва после их удаления', async () => {
    const chat = chatService.list(gameId)[0];
    const { saveId } = session.save('chat snapshot');
    chatService.delete(gameId, chat.id);
    expect(chatRepository.formatTranscripts(gameId)).toBe('');
    expect(registry.loadSavedGame(saveId)).not.toBeNull();
    expect(chatRepository.findById(gameId, chat.id)?.messages.length).toBeGreaterThanOrEqual(3);
    const currentPlayerId = gameRepository.getPlayers(gameId)[0].id;
    expect(gameRepository.getActions(gameId).every(action => action.playerId === currentPlayerId)).toBe(true);
  });

  it('переименовывает, скрывает, независимо копирует и удаляет игру', async () => {
    const server = hubApp.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No ephemeral HTTP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    try {
      const duplicatedResponse = await fetch(`${baseUrl}/api/games/${gameId}/duplicate`, { method: 'POST' });
      expect(duplicatedResponse.status).toBe(200);
      const duplicated = await duplicatedResponse.json() as { gameId: string };
      const copyId = duplicated.gameId;
      const copySession = registry.getSessionOrThrow(copyId);
      expect(copySession.worldId).not.toBe(session.worldId);
      expect(chatService.list(copyId)[0].messages.length).toBeGreaterThanOrEqual(3);

      const copyRegion = copySession.getAllRegions()[0];
      const originalRegion = session.getAllRegions().find(region => region.name === copyRegion.name)!;
      expect(copyRegion.id).not.toBe(originalRegion.id);
      const originalOwner = worldRepository.getRegions(session.worldId)
        .find(region => region.id === originalRegion.id)?.owner;
      worldRepository.updateRegionsBatch([{ id: copyRegion.id, owner: 'CZE' }]);
      expect(worldRepository.getRegions(session.worldId)
        .find(region => region.id === originalRegion.id)?.owner).toBe(originalOwner);

      const renamedResponse = await fetch(`${baseUrl}/api/games/${gameId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Основная кампания', hidden: true }),
      });
      expect(renamedResponse.status).toBe(200);
      const renamed = await renamedResponse.json() as { game: { id: string; name: string; hidden: boolean } };
      expect(renamed.game).toMatchObject({ id: gameId, name: 'Основная кампания', hidden: true });

      const listedResponse = await fetch(`${baseUrl}/api/games`);
      expect(listedResponse.status).toBe(200);
      const listed = await listedResponse.json() as { games: { id: string; name: string }[] };
      expect(listed.games).toHaveLength(2);
      expect(listed.games.find(game => game.id === copyId)?.name).toContain('(2)');

      const deletedResponse = await fetch(`${baseUrl}/api/games/${copyId}`, { method: 'DELETE' });
      expect(deletedResponse.status).toBe(200);
      expect(await deletedResponse.json()).toEqual({ ok: true });
      expect(registry.getSession(copyId)).toBeNull();
      expect(registry.getSession(gameId)).not.toBeNull();
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    }
  });

  it('legacy-сейв без chats не оставляет дипломатические сообщения из будущего', async () => {
    const chat = chatService.list(gameId)[0];
    const { saveId } = session.save('legacy snapshot');
    const row: { data: string } = db.prepare('SELECT data FROM saves WHERE id = ?').get(saveId);
    const parsed: unknown = JSON.parse(row.data);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid test snapshot');
    Reflect.deleteProperty(parsed, 'chats');
    db.prepare('UPDATE saves SET data = ? WHERE id = ?').run(JSON.stringify(parsed), saveId);

    await chatService.postMessage(gameId, chat.id, 'Сообщение из откаченного будущего');
    expect(registry.loadSavedGame(saveId)).not.toBeNull();
    expect(chatService.list(gameId)).toEqual([]);
  });
});
