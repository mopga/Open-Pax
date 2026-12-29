import { Router, type Response } from 'express';
import { SessionBusyError } from '../game-session';
import { LLMError } from '../llm';
import { chatService, ChatServiceError } from '../services/chat.service';

export const chatsRouter = Router();

function respondChatError(res: Response, error: unknown, fallback: string): void {
  if (error instanceof ChatServiceError || error instanceof SessionBusyError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof LLMError) {
    console.error('[Diplomatic chat] LLM error:', error.message);
    res.status(502).json({ error: 'Не удалось получить ответ дипломата. Попробуйте ещё раз.' });
    return;
  }
  console.error('[Diplomatic chat] Error:', error);
  res.status(500).json({ error: fallback });
}

chatsRouter.get('/:id/chats', (req, res) => {
  try {
    res.json({ chats: chatService.list(req.params.id) });
  } catch (error) {
    respondChatError(res, error, 'Не удалось получить дипломатические чаты');
  }
});

chatsRouter.post('/:id/chats', (req, res) => {
  try {
    const chat = chatService.create(req.params.id, req.body?.participantIds);
    res.status(201).json({ chat });
  } catch (error) {
    respondChatError(res, error, 'Не удалось создать дипломатический чат');
  }
});

chatsRouter.patch('/:id/chats/:chatId', (req, res) => {
  try {
    const chat = chatService.update(
      req.params.id,
      req.params.chatId,
      req.body?.title,
      req.body?.participantIds,
    );
    res.json({ chat });
  } catch (error) {
    respondChatError(res, error, 'Не удалось изменить дипломатический чат');
  }
});

chatsRouter.delete('/:id/chats/:chatId', (req, res) => {
  try {
    chatService.delete(req.params.id, req.params.chatId);
    res.json({ ok: true });
  } catch (error) {
    respondChatError(res, error, 'Не удалось удалить дипломатический чат');
  }
});

chatsRouter.post('/:id/chats/:chatId/messages', async (req, res) => {
  try {
    const chat = await chatService.postMessage(req.params.id, req.params.chatId, req.body?.content);
    res.json({ chat });
  } catch (error) {
    respondChatError(res, error, 'Не удалось отправить дипломатическое сообщение');
  }
});

chatsRouter.post('/:id/chats/:chatId/speak', async (req, res) => {
  try {
    const chat = await chatService.speak(req.params.id, req.params.chatId);
    res.json({ chat });
  } catch (error) {
    respondChatError(res, error, 'Не удалось получить ход дипломата');
  }
});
