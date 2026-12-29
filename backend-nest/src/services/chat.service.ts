import { shortId } from '../utils/short-id';
import { gameRepository, worldRepository } from '../repositories';
import { chatRepository, type DiplomaticChat } from '../repositories/chat.repository';
import { getSessionRegistry } from '../session-registry';
import type { GameSession } from '../game-session';
import type { PolityRecord } from '../repositories/world.repository';

export class ChatServiceError extends Error {
  constructor(readonly status: 400 | 404 | 502, message: string) {
    super(message);
    this.name = 'ChatServiceError';
  }
}

export class ChatService {
  private requireGame(gameId: string) {
    const game = gameRepository.findById(gameId);
    if (!game) throw new ChatServiceError(404, 'Game not found');
    return game;
  }

  private requireChat(gameId: string, chatId: string): DiplomaticChat {
    const chat = chatRepository.findById(gameId, chatId);
    if (!chat) throw new ChatServiceError(404, 'Chat not found');
    return chat;
  }

  private validateParticipants(polities: PolityRecord[], playerPolityId: string | undefined, raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > 8) {
      throw new ChatServiceError(400, 'participantIds должен содержать от 1 до 8 государств');
    }
    const ids: string[] = [];
    for (const value of raw) {
      if (typeof value !== 'string' || !value.trim()) {
        throw new ChatServiceError(400, 'Каждый participantId должен быть непустой строкой');
      }
      const id = value.trim();
      if (ids.includes(id)) throw new ChatServiceError(400, 'participantIds не должен содержать дубликаты');
      ids.push(id);
    }

    const available = new Map(
      polities.filter(polity => polity.id !== 'neutral' && polity.id !== playerPolityId)
        .map(polity => [polity.id, polity] as const),
    );
    if (ids.some(id => !available.has(id))) {
      throw new ChatServiceError(400, 'participantIds содержит неизвестное государство или государство игрока');
    }
    return ids;
  }

  private validateTitle(raw: unknown): string {
    if (typeof raw !== 'string') throw new ChatServiceError(400, 'title должен быть строкой');
    const title = raw.trim();
    if (title.length > 120) throw new ChatServiceError(400, 'title не должен превышать 120 символов');
    return title;
  }

  private async appendAiReply(session: GameSession, chat: DiplomaticChat): Promise<DiplomaticChat> {
    const polities = session.getPolities();
    const lastMessage = chat.messages[chat.messages.length - 1];
    const mentionText = lastMessage?.role === 'player' ? lastMessage.content.toLocaleLowerCase('ru-RU') : undefined;
    let speakerId: string | undefined;

    if (mentionText) {
      let mentionPosition = Number.POSITIVE_INFINITY;
      for (const participantId of chat.participantIds) {
        const name = polities.find(polity => polity.id === participantId)?.name ?? participantId;
        const position = mentionText.indexOf(name.toLocaleLowerCase('ru-RU'));
        if (position >= 0 && position < mentionPosition) {
          speakerId = participantId;
          mentionPosition = position;
        }
      }
    }
    if (!speakerId) {
      let lastAiSender: string | undefined;
      for (let i = chat.messages.length - 1; i >= 0; i--) {
        if (chat.messages[i].role === 'polity') {
          lastAiSender = chat.messages[i].senderId;
          break;
        }
      }
      const previousIndex = lastAiSender ? chat.participantIds.indexOf(lastAiSender) : -1;
      speakerId = chat.participantIds[(previousIndex + 1) % chat.participantIds.length];
    }
    if (!speakerId) throw new ChatServiceError(400, 'В чате нет государств для ответа');

    let reply: string;
    try {
      reply = await session.getDiplomaticReply(chat, speakerId);
    } catch (error) {
      console.error('[Diplomatic chat] AI reply failed:', error);
      throw new ChatServiceError(502, 'Не удалось получить ответ дипломата. Попробуйте ещё раз.');
    }
    let previousName: string | undefined;
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      if (chat.messages[i].senderId === speakerId) {
        previousName = chat.messages[i].senderName;
        break;
      }
    }
    const speakerName = polities.find(polity => polity.id === speakerId)?.name ?? previousName ?? speakerId;
    chatRepository.addMessage(chat.id, {
      id: shortId(),
      senderId: speakerId,
      senderName: speakerName,
      role: 'polity',
      content: reply,
      createdAt: new Date().toISOString(),
    });
    return chatRepository.findById(session.id, chat.id)!;
  }

  list(gameId: string): DiplomaticChat[] {
    this.requireGame(gameId);
    return chatRepository.listByGame(gameId);
  }

  create(gameId: string, rawParticipants: unknown): DiplomaticChat {
    const game = this.requireGame(gameId);
    getSessionRegistry().getSessionOrThrow(gameId).assertIdle();
    const polities = worldRepository.getPolities(game.world_id);
    const participantIds = this.validateParticipants(polities, game.players[0]?.polityId, rawParticipants);
    const names = new Map(polities.map(polity => [polity.id, polity.name] as const));
    const title = participantIds.map(id => names.get(id) ?? id).join(', ').slice(0, 120);
    return chatRepository.create(gameId, shortId(), title, participantIds, new Date().toISOString());
  }

  update(gameId: string, chatId: string, rawTitle: unknown, rawParticipants: unknown): DiplomaticChat {
    const game = this.requireGame(gameId);
    getSessionRegistry().getSessionOrThrow(gameId).assertIdle();
    this.requireChat(gameId, chatId);
    const title = rawTitle === undefined ? undefined : this.validateTitle(rawTitle);
    const participantIds = rawParticipants === undefined
      ? undefined
      : this.validateParticipants(
        worldRepository.getPolities(game.world_id),
        game.players[0]?.polityId,
        rawParticipants,
      );
    return chatRepository.update(gameId, chatId, { title, participantIds }, new Date().toISOString())!;
  }

  delete(gameId: string, chatId: string): void {
    this.requireGame(gameId);
    getSessionRegistry().getSessionOrThrow(gameId).assertIdle();
    if (!chatRepository.delete(gameId, chatId)) throw new ChatServiceError(404, 'Chat not found');
  }

  async postMessage(gameId: string, chatId: string, rawContent: unknown): Promise<DiplomaticChat> {
    this.requireGame(gameId);
    const chat = this.requireChat(gameId, chatId);
    if (typeof rawContent !== 'string') throw new ChatServiceError(400, 'content должен быть строкой');
    const content = rawContent.trim();
    if (!content || content.length > 4000) {
      throw new ChatServiceError(400, 'content должен содержать от 1 до 4000 символов');
    }
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    const player = session.getPlayer();
    if (!player) throw new Error('Player not found');
    const playerPolity = session.getPolities().find(polity => polity.id === player.polityId);

    return session.withExclusiveLock(async () => {
      // Сообщение игрока фиксируем до обращения к модели: при 502 оно остаётся в БД.
      chatRepository.addMessage(chat.id, {
        id: shortId(),
        senderId: player.polityId ?? player.id,
        senderName: playerPolity?.name ?? player.name,
        role: 'player',
        content,
        createdAt: new Date().toISOString(),
      });
      return this.appendAiReply(session, this.requireChat(gameId, chatId));
    });
  }

  async speak(gameId: string, chatId: string): Promise<DiplomaticChat> {
    this.requireGame(gameId);
    const chat = this.requireChat(gameId, chatId);
    const session = getSessionRegistry().getSessionOrThrow(gameId);
    return session.withExclusiveLock(() => this.appendAiReply(session, chat));
  }
}

export const chatService = new ChatService();
