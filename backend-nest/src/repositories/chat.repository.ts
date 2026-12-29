import db from '../database';

export interface DiplomaticMessage {
  id: string;
  senderId: string;
  senderName: string;
  role: 'player' | 'polity';
  content: string;
  createdAt: string;
}

export interface DiplomaticChat {
  id: string;
  title: string;
  participantIds: string[];
  createdAt: string;
  updatedAt: string;
  messages: DiplomaticMessage[];
}

function participantIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

interface ChatRow {
  id: string;
  title: string;
  participant_ids: string;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  chat_id: string;
  sender_id: string;
  sender_name: string;
  role: 'player' | 'polity';
  content: string;
  created_at: string;
}

export const chatRepository = {
  listByGame(gameId: string): DiplomaticChat[] {
    const rows = db.prepare(`
      SELECT * FROM diplomatic_chats WHERE game_id = ?
      ORDER BY created_at, rowid
    `).all(gameId) as ChatRow[];
    if (rows.length === 0) return [];

    const messageRows = db.prepare(`
      SELECT m.* FROM diplomatic_messages m
      JOIN diplomatic_chats c ON c.id = m.chat_id
      WHERE c.game_id = ? ORDER BY m.rowid
    `).all(gameId) as MessageRow[];
    const messages = new Map<string, DiplomaticMessage[]>();
    for (const row of messageRows) {
      const list = messages.get(row.chat_id) ?? [];
      list.push({
        id: row.id,
        senderId: row.sender_id,
        senderName: row.sender_name,
        role: row.role,
        content: row.content,
        createdAt: row.created_at,
      });
      messages.set(row.chat_id, list);
    }

    return rows.map(row => ({
      id: row.id,
      title: row.title,
      participantIds: participantIds(row.participant_ids),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: messages.get(row.id) ?? [],
    }));
  },

  findById(gameId: string, chatId: string): DiplomaticChat | null {
    const row = db.prepare(
      'SELECT * FROM diplomatic_chats WHERE id = ? AND game_id = ?'
    ).get(chatId, gameId) as ChatRow | undefined;
    if (!row) return null;
    const messages = db.prepare(
      'SELECT * FROM diplomatic_messages WHERE chat_id = ? ORDER BY rowid'
    ).all(chatId) as MessageRow[];
    return {
      id: row.id,
      title: row.title,
      participantIds: participantIds(row.participant_ids),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      messages: messages.map(row => ({
        id: row.id,
        senderId: row.sender_id,
        senderName: row.sender_name,
        role: row.role,
        content: row.content,
        createdAt: row.created_at,
      })),
    };
  },

  create(gameId: string, id: string, title: string, participants: string[], now: string): DiplomaticChat {
    db.prepare(`
      INSERT INTO diplomatic_chats (id, game_id, title, participant_ids, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, gameId, title, JSON.stringify(participants), now, now);
    return this.findById(gameId, id)!;
  },

  update(
    gameId: string,
    chatId: string,
    updates: { title?: string; participantIds?: string[] },
    now: string,
  ): DiplomaticChat | null {
    const fields: string[] = [];
    const values: string[] = [];
    if (updates.title !== undefined) {
      fields.push('title = ?');
      values.push(updates.title);
    }
    if (updates.participantIds !== undefined) {
      fields.push('participant_ids = ?');
      values.push(JSON.stringify(updates.participantIds));
    }
    if (fields.length > 0) {
      fields.push('updated_at = ?');
      values.push(now, chatId, gameId);
      db.prepare(`UPDATE diplomatic_chats SET ${fields.join(', ')} WHERE id = ? AND game_id = ?`).run(...values);
    }
    return this.findById(gameId, chatId);
  },

  delete(gameId: string, chatId: string): boolean {
    return db.prepare('DELETE FROM diplomatic_chats WHERE id = ? AND game_id = ?').run(chatId, gameId).changes > 0;
  },

  addMessage(chatId: string, message: DiplomaticMessage): void {
    db.transaction(() => {
      db.prepare(`
        INSERT INTO diplomatic_messages (id, chat_id, sender_id, sender_name, role, content, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        message.id, chatId, message.senderId, message.senderName,
        message.role, message.content, message.createdAt,
      );
      db.prepare('UPDATE diplomatic_chats SET updated_at = ? WHERE id = ?').run(message.createdAt, chatId);
    })();
  },

  /** Восстановить чаты из сейва. Для старого формата передаётся пустой список. */
  replaceForGame(gameId: string, chats: DiplomaticChat[]): void {
    db.transaction(() => {
      db.prepare('DELETE FROM diplomatic_chats WHERE game_id = ?').run(gameId);
      const insertChat = db.prepare(`
        INSERT INTO diplomatic_chats (id, game_id, title, participant_ids, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const insertMessage = db.prepare(`
        INSERT INTO diplomatic_messages (id, chat_id, sender_id, sender_name, role, content, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const chat of chats) {
        insertChat.run(
          chat.id, gameId, chat.title, JSON.stringify(chat.participantIds), chat.createdAt, chat.updatedAt,
        );
        for (const message of chat.messages) {
          insertMessage.run(
            message.id, chat.id, message.senderId, message.senderName,
            message.role, message.content, message.createdAt,
          );
        }
      }
    })();
  },

  /** Все существующие переписки для следующего simulation prompt, без LLM-вызовов. */
  formatTranscripts(gameId: string): string {
    const chats = this.listByGame(gameId);
    if (chats.length === 0) return '';
    const polities = new Map<string, string>(
      (db.prepare(`
        SELECT wp.id, wp.name FROM world_polities wp
        JOIN games g ON g.world_id = wp.world_id WHERE g.id = ?
      `).all(gameId) as { id: string; name: string }[]).map(row => [row.id, row.name] as const),
    );
    const player = db.prepare(
      'SELECT name FROM players WHERE game_id = ? ORDER BY rowid LIMIT 1'
    ).get(gameId) as { name: string } | undefined;

    return chats.map(chat => {
      const participants = [
        `Игрок (${player?.name ?? 'неизвестно'})`,
        ...chat.participantIds.map(id => `${polities.get(id) ?? id} (${id})`),
      ].join(', ');
      const lines = chat.messages.length > 0
        ? chat.messages.map(message => `[${message.createdAt}] ${message.senderName}: ${message.content}`)
        : ['(сообщений нет)'];
      return [
        `Чат «${chat.title}»`,
        `Участники: ${participants}`,
        `Создан: ${chat.createdAt}; обновлён: ${chat.updatedAt}`,
        ...lines,
      ].join('\n');
    }).join('\n\n');
  },
};
