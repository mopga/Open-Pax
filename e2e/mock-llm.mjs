import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL = 'open-pax-local-test';
const requestLog = [];
let malformedSent = false;
let nextSimulation = {};
let releaseHeldSimulation = null;

function simulationContent(messages) {
  const prompt = messages.map(message => message.content).join('\n');
  const match = prompt.match(/между (\d{4}-\d{2}-\d{2}) и (\d{4}-\d{2}-\d{2})/i);
  const start = match?.[1] ?? '1951-01-01';
  const end = match?.[2] ?? '1951-02-01';
  const eventDate = new Date(new Date(`${start}T00:00:00Z`).getTime() + 7 * 86_400_000)
    .toISOString().slice(0, 10);
  return JSON.stringify({
    events: [
      {
        headline: 'Государства ответили на решения игрока',
        description: 'Дипломатические и военные ведомства скорректировали планы с учётом последних приказов и переговоров.',
        date: eventDate > end ? end : eventDate,
        kind: 'reaction',
        mapChanges: [],
      },
      {
        headline: 'Начался новый международный кризис',
        description: 'Независимые события изменили расстановку сил и создали условия для следующего раунда.',
        date: end,
        kind: 'independent',
        mapChanges: [],
      },
    ],
    narration: 'Период завершён: «Государства ответили на решения игрока» и «Начался новый международный кризис» изменили стратегическую ситуацию.',
    voided: [],
    targetDate: end,
    worldChanges: { regionOwners: {}, regionColors: {}, newFeatures: [], deletedFeatures: [] },
  });
}

function responseContent(messages) {
  const system = messages.find(message => message.role === 'system')?.content ?? '';
  const prompt = messages.map(message => message.content).join('\n');
  if (/Ты симулируешь пошаговую стратегическую игру|Ты — симулятор альтернативной истории/i.test(prompt)) {
    if (prompt.includes('__MALFORMED_ONCE__') && !malformedSent) {
      malformedSent = true;
      return '{"events":[';
    }
    return simulationContent(messages);
  }
  if (/конвертируешь решение игрока/i.test(prompt)) {
    return JSON.stringify({ type: 'action', text: 'Реализовать план игрока через профильные ведомства с контролем сроков и ресурсов' });
  }
  if (/конвертируешь решения игрока/i.test(prompt)) {
    return JSON.stringify([{ index: 1, type: 'action', text: 'Реализовать подготовленный игроком стратегический план' }]);
  }
  if (/Тем для беспокойства/i.test(prompt)) {
    return JSON.stringify({
      suggestions: [{
        topic: 'Баланс сил и международная реакция',
        description: 'Последние решения меняют отношения с соседями и требуют подготовки дипломатического ответа.',
        actions: [{ title: 'Подготовить переговоры', content: 'Запросить встречу с соседними государствами и согласовать условия деэскалации.' }],
      }],
    });
  }
  if (/\[Сообщение от игрока\]|главного советника|мудрый советник/i.test(prompt)) {
    if (system.includes('E2E_ADVISOR_OVERRIDE')) return 'OK';
    return '**Краткая оценка:** сохраняйте инициативу, но заранее учитывайте ответ соседей. Сначала закрепите дипломатические договорённости, затем начинайте ресурсоёмкие проекты.';
  }
  if (/\[Дипломатический чат|дипломатический представитель|международных переговоров/i.test(`${system}\n${prompt}`)) {
    return 'Мы рассмотрели ваше предложение и готовы продолжить переговоры при условии взаимных гарантий.';
  }
  if (/консолид/i.test(prompt)) return 'Сводка предыдущих раундов: игрок развивал государство, вёл переговоры и реагировал на международные кризисы.';
  return 'OK';
}

function writeJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

export async function startMockLLM(port = 8099) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      writeJson(res, 200, { object: 'list', data: [{ id: MODEL, object: 'model', owned_by: 'local' }] });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/') {
      writeJson(res, 200, { status: 'ok', model: MODEL });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/__requests') {
      writeJson(res, 200, { requests: requestLog });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/__control') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const control = JSON.parse(body || '{}');
      if (control.nextSimulation) nextSimulation = control.nextSimulation;
      if (control.release && releaseHeldSimulation) {
        releaseHeldSimulation();
        releaseHeldSimulation = null;
      }
      writeJson(res, 200, { ok: true });
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      writeJson(res, 404, { error: { message: 'Not found' } });
      return;
    }

    let body = '';
    for await (const chunk of req) body += chunk;
    let request;
    try {
      request = JSON.parse(body);
    } catch {
      writeJson(res, 400, { error: { message: 'Invalid JSON' } });
      return;
    }
    const messages = Array.isArray(request.messages) ? request.messages : [];
    const isSimulation = /Ты симулируешь пошаговую стратегическую игру|Ты — симулятор альтернативной истории/i
      .test(messages.map(message => message.content).join('\n'));
    const simulationOptions = isSimulation ? nextSimulation : {};
    if (isSimulation) nextSimulation = {};
    let content = responseContent(messages);
    if (simulationOptions.malformed) content = '{"events":[{"headline":"Обрыв","date":"1951-01-08","mapChanges":[]}]';
    const finishReason = simulationOptions.finishReason ?? 'stop';
    requestLog.push({
      at: new Date().toISOString(),
      stream: Boolean(request.stream),
      maxTokens: request.max_tokens,
      system: messages.find(message => message.role === 'system')?.content ?? '',
      prompt: messages.map(message => message.content).join('\n'),
      content,
    });
    if (simulationOptions.hold) {
      await new Promise(resolve => { releaseHeldSimulation = resolve; });
    }
    if (requestLog.length > 30) requestLog.shift();
    const usage = {
      prompt_tokens: Math.max(1, Math.ceil(JSON.stringify(messages).length / 4)),
      completion_tokens: Math.max(1, Math.ceil(content.length / 4)),
    };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;

    if (request.stream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      for (let offset = 0; offset < content.length; offset += 100) {
        const delta = content.slice(offset, offset + 100);
        res.write(`data: ${JSON.stringify({
          id: 'chatcmpl-local', object: 'chat.completion.chunk', model: MODEL,
          choices: [{ index: 0, delta: { content: delta } }],
        })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({
        id: 'chatcmpl-local', object: 'chat.completion.chunk', model: MODEL,
        choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: 'chatcmpl-local', object: 'chat.completion.chunk', model: MODEL, choices: [], usage,
      })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }

    writeJson(res, 200, {
      id: 'chatcmpl-local', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason }],
      usage,
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  const url = `http://127.0.0.1:${actualPort}/v1`;
  console.log(`[mock-llm] ${url} (${MODEL})`);
  return {
    url,
    close: () => new Promise(resolve => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await startMockLLM(Number(process.env.MOCK_LLM_PORT) || 8099);
}
