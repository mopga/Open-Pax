import type { PromptVariables } from './types';
import type { DiplomaticChat } from '../repositories/chat.repository';

export interface ChatPromptParticipant {
  id: string;
  name: string;
  description?: string;
}

/** Контекст, который обязателен и при пресетном override промпта чата. */
export function buildChatDialogSuffix(
  chat: DiplomaticChat,
  speaker: ChatPromptParticipant,
  participants: ChatPromptParticipant[],
): string {
  const participantList = participants.map(participant =>
    `- ${participant.name} (${participant.id})${participant.description ? `: ${participant.description}` : ''}`
  ).join('\n');
  const history = chat.messages.length > 0
    ? chat.messages.map(message => `[${message.createdAt}] ${message.senderName}: ${message.content}`).join('\n')
    : '(переписки ещё нет)';

  return `\n\n[Дипломатический чат «${chat.title}»]
[Участники — государства]
${participantList}

[История текущего чата]
${history}

Сейчас отвечает только ${speaker.name}. Отвечай от первого лица как её дипломатический представитель: учитывай интересы своей страны и позицию других участников. Это дипломатическая переписка, а не консультация игрока: не давай советов игроку, не анализируй интерфейс или правила игры и не говори от имени других стран. Напиши одно содержательное сообщение по-русски, без JSON, служебных пометок и префикса с именем говорящего.`;
}

export function buildChatGameContext(vars: PromptVariables): string {
  return `\n\n[Лор мира]
${vars.WORLD_BEFORE_ROUND_ONE_TEXT}

[Текущая дата]
${vars.ORIGIN_ROUND_GRAMMATICAL_DATE} (${vars.ORIGIN_ROUND_DATE})

[Сложность игры]
${vars.DIFFICULTY_DESCRIPTION_JUMP_FORWARD}

[История мира: конспект и последние раунды]
${vars.ALL_EVENTS_WITH_CONSOLIDATION || '(событий ещё нет)'}

[Государство игрока]
${vars.PLAYER_POLITY}

[Краткое состояние карты]
${vars.GRAND_MAP_DESCRIPTION}`;
}

export function buildChatPrompt(
  vars: PromptVariables,
  chat: DiplomaticChat,
  speaker: ChatPromptParticipant,
  participants: ChatPromptParticipant[],
): string {
  return `Ты — дипломатический представитель государства ${speaker.name} в альтернативно-историческом мире. Соблюдай лор мира и текущую расстановку сил.${buildChatGameContext(vars)}${buildChatDialogSuffix(chat, speaker, participants)}`;
}
