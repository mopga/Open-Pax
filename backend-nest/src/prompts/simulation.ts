/**
 * Open-Pax — Simulation Prompt
 * ============================
 * Основной движок симуляции (time-rewind.md)
 */

import { PromptVariables, SimulationResult, SimulationEvent, VoidedAction } from './types';
import { parseJsonLoose } from '../utils/json-repair';

/**
 * Инструкция режима auto-jump: модель сама выбирает фактическую целевую дату
 * («к следующему важному событию») и возвращает её в targetDate.
 * Вынесено в экспорт: используется и дефолтным промптом, и переопределённым
 * пресетным шаблоном (prompt-builder дописывает её после рендера шаблона).
 */
export function buildAutoJumpInstruction(vars: PromptVariables): string {
  return `\nПравила auto-jump:
- Игрок попросил промотать время ДО СЛЕДУЮЩЕГО ВАЖНОГО СОБЫТИЯ (в пределах горизонта до ${vars.TARGET_ROUND_DATE}).
- Останови симуляцию на первом по-настоящему значимом событии и верни его дату в поле "targetDate" (YYYY-MM-DD).
- Событий может быть мало (1-3) — это нормально для этого режима.`;
}

/**
 * Построить промпт для симуляции хода
 * @param opts.autoJump — режим «к следующему важному событию»: модель сама
 *   выбирает фактическую целевую дату и возвращает её в targetDate.
 */
export function buildSimulationPrompt(vars: PromptVariables, opts?: { autoJump?: boolean }): string {
  const autoJumpInstruction = opts?.autoJump ? buildAutoJumpInstruction(vars) : '';
  return `Ты симулируешь пошаговую стратегическую игру. Игрок играет за политию ${vars.PLAYER_POLITY}; все остальные политии мира управляются тобой.

Игрок может попробовать что угодно, но успех его действий зависит от реализма. НИКОГДА не выполняй действия ЗА игрока: событие, совершаемое политией ${vars.PLAYER_POLITY}, происходит ТОЛЬКО если игрок явно отдал такой приказ в этом раунде. Даже исторические действия этой страны симулируй лишь тогда, когда игрок их реально предпринял. Если действий от игрока нет — его полития не проявляет инициативы.

Это ограничение касается ТОЛЬКО инициативы политии игрока — оно не делает её территории неприкосновенными. Все остальные политии управляются тобой и действуют по своим интересам: они вправе воевать с политией игрока, оккупировать и отбирать её регионы. Такие события и mapChanges (в т.ч. передача региона, принадлежащего игроку, другой политии) разрешены всегда. Приказ игрока описывает только его собственные действия; реакции других стран на этот приказ симулируй самостоятельно.

${vars.DIFFICULTY_DESCRIPTION_JUMP_FORWARD}

[Контекст игры]

Это описание временной шкалы и мира игры до начала игры:

${vars.WORLD_BEFORE_ROUND_ONE_TEXT}

[Правила симуляции]

${vars.HISTORICAL_PRESET_SIMULATION_RULES}

Каждая полития в этой игре имеет определённый цвет и название.

*Смена режима (Regime Change).* Цвет и имя политии меняются ТОЛЬКО при смене фундаментального способа правления: демократия становится коммунистической, монархия — республикой, один фашистский строй — другим. Новый президент, король или премьер — это НЕ смена режима: имя и цвет не трогай. Не путай марионеточные государства с их сюзеренами. Если игрок в действии просит сменить имя или цвет своей политии — разрешай в любой момент.

[Структура игры]

В игре есть динамическая карта. Внимательно отнесись к передаче регионов.

*Понимание регионов.* В игре есть точно ${vars.GRAND_MAP_DESCRIPTION_NO_CITY.split('\n\n').length} регионов. Регионы - это не просто земля. Регионы включают моря и проливы.

*Батальоны.* Появляются на карте и могут перемещаться. Обязательно используй тег "battalion".

*Важные правила вывода:*
- Каждое событие имеет заголовок, описание и возможно изменения карты
- Заголовок - одно предложение
- Описание - качественные детали
- Число событий пропорционально длине прыжка: чем больше времени прошло, тем больше событий, но НЕ больше 25-30 за ход. На длинном прыжке равномерно распределяй события по всему периоду — не обрывай симуляцию на середине
- Блокноты с цитатами: 0-3 события
- НЕ создавай события-пустышки: "Ничего не произошло", "Начало года", "Конец года", "Итоги года". Ты создаёшь таймлайн — каждое событие значимо
- Покрывай весь мир: политику, экономику, исторические события, а не только политию игрока
- Смешивай последствия приказов игрока с независимыми событиями мира. Независимые события выбирай из лора и правил текущего пресета, а не из универсального случайного списка
- Для каждого события ставь "kind": "reaction", если это последствие приказа игрока, или "independent", если событие возникло автономно
- НИКОГДА не пиши "(fictional)", "(a-historical)" или "Player Polity" в заголовках и текстах событий. Политику игрока называй просто по имени

[Правила редактирования карты]

- Создать новую политию - новое имя, цвет, регионы
- Удалить политию - все регионы становятся нейтральными
- Обновить политию - изменить имя/цвет существующей
- Передать регион - просто смена владельца
- ВАЖНО: регионы и политии адресуй ТОЛЬКО по именам, в точности как они
  перечислены в [Описание карты] ниже (например "Германия", "США").
  Никаких id, координат или выдуманных названий.

*Передача регионов.*
- Война и конфликт — передачи частые, в мирное время — редкие, но возможны (уступка, продажа, договор)
- Передавай регионы постепенно и логично: захваченный регион должен примыкать к линии фронта / территории захватчика. Не оставляй регион в полном окружении врагом без логичного объяснения (котёл, анклав)
- При передаче региона создавать новую политию НЕ обязательно — зависит от ситуации

*Жизненный цикл политий.*
- Если новая полития встаёт на регионах разгромленной старой — сначала создай новую политию, потом передай ей регионы
- Распускай политию ТОЛЬКО если у неё не осталось регионов И её правительство и народ утратили волю к существованию именно этой политии; иначе — правительство в изгнании на последнем регионе
- Гражданская война: создай политии-фракции в логичных (или исторических) регионах старой политии. Если старая полития сама участвует в войне — обнови ей имя/цвет; если развалилась на фракции — распусти и создай новые
- Марионетки: каждое провозглашённое подчинённое государство — отдельная новая полития в правильном месте

[Флаги]

Политии могут иметь флаги. Описывай новый флаг если это логично.

[Язык]

${vars.LANGUAGE === 'russian' ? 'Твой вывод должен быть на русском языке.' : 'Вывод на английском.'}

[История событий]

Вот история всего, что произошло в предыдущих раундах:

${vars.ALL_EVENTS_WITH_CONSOLIDATION || '(Событий пока нет - это первый раунд)'}

[Даты]

Начальная дата игры: ${vars.STARTING_ROUND_DATE}
Текущая дата (Origin Date): ${vars.ORIGIN_ROUND_DATE}
Целевая дата (Target Date): ${vars.TARGET_ROUND_DATE}

Раунд: ${vars.CURRENT_ROUND_NUMBER}

[Действия игрока]

Действия игрока в этом раунде:

${vars.PLAYER_ACTIONS_THIS_ROUND || '(Нет действий)'}

[Все прошлые действия]

${vars.PLAYER_EVERY_ACTION_NOT_PREVIOUS || '(Нет прошлых действий)'}

[Описание карты]

${vars.GRAND_MAP_DESCRIPTION_NO_CITY}

Вся эта информация отражает геополитическую ситуацию на дату: ${vars.ORIGIN_ROUND_DATE}

[Дипломатия]

${vars.CHATS_NON_CONSOLIDATED_ROUNDS || '(Дипломатии не было)'}

---

Теперь симулируй события между ${vars.ORIGIN_ROUND_DATE} и ${vars.TARGET_ROUND_DATE}.

Твой вывод ДОЛЖЕН быть в следующем JSON формате:
{
  "events": [
    {
      "headline": "Заголовок события",
      "description": "Описание события (2-4 предложения)",
      "date": "YYYY-MM-DD",
      "kind": "reaction|independent",
      "mapChanges": [
        {
          "type": "transfer|create_polity|update_polity|dissolve_polity|delete|update|spawn_battalion|move_battalion",
          "regionName": "ИМЯ региона из описания карты",
          "newOwner": "ИМЯ политии-получателя (transfer) или новой политии (create_polity)",
          "polityName": "ИМЯ существующей политии (update_polity, dissolve_polity)",
          "regionNames": ["ещё регионы новой политии (create_polity)"],
          "newName": "новое имя (update_polity — политии, update — региона)",
          "newColor": "#hex (новая полития или update_polity)"
        }
      ]
    }
  ],
  "narration": "Общий нарратив о произошедшем за этот период (3-5 предложений)",
  "voided": [
    { "action": "текст действия игрока", "reason": "почему оно нереалистично" }
  ],
  "worldChanges": {
    "regionOwners": { "ИМЯ региона": "ИМЯ политии" },
    "regionColors": { "ИМЯ региона": "#hex" }
  }
}

Правила mapChanges:
- Карта состоит из РЕГИОНОВ (области, провинции, штаты); полития владеет многими
  регионами. Территория меняется только передачей отдельных регионов.
- "transfer": регион "regionName" переходит к политии "newOwner" (существующей
  или новой — тогда добавь "newColor").
- "create_polity": новая полития "newOwner" с цветом "newColor" и регионами
  "regionName" + "regionNames" (отделение, восстание, марионетка).
- "update_polity": смена имени ("newName") и/или цвета ("newColor") политии
  "polityName" — только при смене строя.
- "dissolve_polity": полития "polityName" распадается, её регионы становятся ничьими.
- "delete": регион "regionName" становится ничьим; "update": переименование региона.
- "spawn_battalion" (появление батальона в регионе), "move_battalion" (с targetRegionName).
- Имена регионов и политий — ТОЛЬКО из [Описание карты] (или имя новой политии,
  если ты её создаёшь). НЕ используй id и координаты.
- Если границы не менялись — оставляй "mapChanges" пустым массивом.
- "worldChanges.regionOwners" дублирует итоговые смены владельцев по именам.

Правила voided:
- Если действие игрока нереалистично для этого мира и периода (например,
  "захватить весь мир за неделю", технологии из будущего) — НЕ выполняй его,
  а добавь в "voided" с понятным игроку объяснением. Остальные действия
  выполняй как обычно. Если всё реалистично — "voided": [].
${autoJumpInstruction}

VERY IMPORTANT: Отвечай ТОЛЬКО валидным JSON, без markdown форматирования, без пояснений.`;
}

export class SimulationResponseError extends Error {
  constructor(reason: string) {
    super(`Не удалось разобрать ответ модели: ${reason}. Ход не выполнен, повторите запрос.`);
    this.name = 'SimulationResponseError';
  }
}

const MAP_CHANGE_TYPES: Record<string, true> = {
  transfer: true, create: true, update: true, delete: true,
  spawn_battalion: true, move_battalion: true,
  create_polity: true, update_polity: true, dissolve_polity: true,
};

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = [31, year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function parseMapChanges(value: unknown, eventIndex: number) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`events[${eventIndex}].mapChanges должен быть массивом`);
  const stringFields = ['regionName', 'polityName', 'regionId', 'newOwner', 'newColor', 'newName', 'targetRegionName'];
  return value.map((change, changeIndex) => {
    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      throw new Error(`events[${eventIndex}].mapChanges[${changeIndex}] должен быть объектом`);
    }
    if (typeof change.type !== 'string' || !Object.prototype.hasOwnProperty.call(MAP_CHANGE_TYPES, change.type)) {
      throw new Error(`events[${eventIndex}].mapChanges[${changeIndex}].type не поддерживается`);
    }
    for (const field of stringFields) {
      if (change[field] !== undefined && typeof change[field] !== 'string') {
        throw new Error(`events[${eventIndex}].mapChanges[${changeIndex}].${field} должен быть строкой`);
      }
    }
    if (change.regionNames !== undefined && (!Array.isArray(change.regionNames)
      || change.regionNames.some((name: unknown) => typeof name !== 'string'))) {
      throw new Error(`events[${eventIndex}].mapChanges[${changeIndex}].regionNames должен быть массивом строк`);
    }
    if (change.feature !== undefined && (!change.feature || typeof change.feature !== 'object'
      || Array.isArray(change.feature) || (change.feature.name !== undefined && typeof change.feature.name !== 'string'))) {
      throw new Error(`events[${eventIndex}].mapChanges[${changeIndex}].feature содержит неверные данные`);
    }
    return change;
  });
}

export function parseSimulationResponse(text: string): SimulationResult {
  const emptyWorldChanges = { regionOwners: {}, regionColors: {}, newFeatures: [], deletedFeatures: [] };
  try {
    const parsed = parseJsonLoose<any>(text, { repairTruncated: false });
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.events)) {
      throw new Error('В ответе отсутствует обязательный массив events');
    }

    const events: SimulationEvent[] = [];
    for (const [index, raw] of parsed.events.entries()) {
      if (!raw || typeof raw.headline !== 'string' || raw.headline.trim() === '') {
        throw new Error(`Событие events[${index}] не содержит headline`);
      }
      if (!isCalendarDate(raw.date)) {
        throw new Error(`Событие events[${index}] содержит неверную date; ожидается существующая дата YYYY-MM-DD`);
      }
      events.push({
        headline: raw.headline,
        description: typeof raw.description === 'string' ? raw.description : '',
        date: raw.date,
        kind: raw.kind === 'reaction' || raw.kind === 'independent' ? raw.kind : 'world',
        mapChanges: parseMapChanges(raw.mapChanges, index),
      });
    }

    if (parsed.worldChanges !== undefined) {
      const changes = parsed.worldChanges;
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
        throw new Error('worldChanges должен быть объектом');
      }
      for (const key of ['regionOwners', 'regionColors']) {
        const values = changes[key];
        if (values === undefined) continue;
        if (!values || typeof values !== 'object' || Array.isArray(values)
          || Object.values(values).some(value => typeof value !== 'string' || !value.trim())) {
          throw new Error(`worldChanges.${key} должен быть словарём непустых строк`);
        }
      }
    }

    const voided: VoidedAction[] = [];
    for (const raw of Array.isArray(parsed.voided) ? parsed.voided : []) {
      if (!raw || typeof raw.action !== 'string') continue;
      voided.push({ action: raw.action, reason: typeof raw.reason === 'string' ? raw.reason : '' });
    }

    if (parsed.targetDate !== undefined && !isCalendarDate(parsed.targetDate)) {
      throw new Error('targetDate должен быть существующей датой YYYY-MM-DD');
    }

    return {
      events,
      narration: typeof parsed.narration === 'string' ? parsed.narration : 'Мир изменился...',
      worldChanges: { ...emptyWorldChanges, ...(parsed.worldChanges ?? {}) },
      voided,
      targetDate: parsed.targetDate,
    };
  } catch (e) {
    console.error('[PARSER] Failed to parse simulation response:', e);
    const reason = e instanceof Error ? e.message : String(e);
    throw new SimulationResponseError(reason);
  }
}
