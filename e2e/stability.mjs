/**
 * Сквозная стабилизация: реальный backend + OpenAI-compatible mock + временная SQLite.
 * Проверяются 502 без мутаций, повтор хода, maxTokens, 409 во время генерации,
 * Intervene по SSE, save/load/rewind и перезапуск backend-процесса.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMockLLM } from './mock-llm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(os.tmpdir(), `open-pax-stability-${process.pid}-${Date.now()}.db`);
const mock = await startMockLLM(0);
const mockBase = mock.url.replace(/\/v1$/, '');
let backend = null;
let backendOutput = '';
let base = '';

async function freePort() {
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : 0;
  await new Promise(resolve => server.close(resolve));
  assert.ok(port > 0);
  return port;
}

// Это межпроцессная интеграция: fake timers не могут управлять backend и mock.
async function waitFor(check, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backend?.exitCode !== null && backend?.exitCode !== undefined) {
      throw new Error(`Backend exited early (${backend.exitCode})\n${backendOutput}`);
    }
    try {
      const value = await check();
      if (value) return value;
    } catch { /* процесс ещё стартует */ }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Timeout: ${description}\n${backendOutput}`);
}

async function startBackend() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  backendOutput = '';
  backend = spawn(process.execPath, ['dist/index.js'], {
    cwd: path.join(ROOT, 'backend-nest'),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      OPEN_PAX_DB_PATH: DB,
      LLM_CONFIG_PATH: path.join(os.tmpdir(), `no-open-pax-config-${process.pid}.json`),
      LLM_PROVIDER: 'openai-compatible',
      LLM_BASE_URL: mock.url,
      LLM_API_KEY: '',
      LLM_MODEL: 'open-pax-local-test',
      LLM_MAX_TOKENS: '12288',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backend.stdout.on('data', chunk => { backendOutput += chunk; });
  backend.stderr.on('data', chunk => { backendOutput += chunk; });
  await waitFor(async () => {
    const response = await fetch(`${base}/health`);
    return response.ok;
  }, 'backend health');
  console.log(`[stability] backend ready: ${base}`);
}

async function stopBackend() {
  if (!backend) return;
  const stopped = once(backend, 'exit');
  backend.kill('SIGTERM');
  await stopped;
  backend = null;
  console.log('[stability] backend stopped');
}

async function api(route, { method = 'GET', body, status = 200 } = {}) {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(data)}`);
  return data;
}

async function control(nextSimulation) {
  const response = await fetch(`${mockBase}/__control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(nextSimulation ? { nextSimulation } : {}),
  });
  assert.equal(response.status, 200);
}

async function releaseSimulation() {
  const response = await fetch(`${mockBase}/__control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ release: true }),
  });
  assert.equal(response.status, 200);
}

async function requests() {
  const response = await fetch(`${mockBase}/__requests`);
  assert.equal(response.status, 200);
  return (await response.json()).requests;
}

async function gameState(gameId) {
  return api(`/api/games/${gameId}`);
}

try {
  await startBackend();
  const templates = (await api('/api/templates')).templates;
  const coldWar = templates.find(template => /1951|холодн|cold/i.test(`${template.name} ${template.start_date}`));
  assert.ok(coldWar, 'Холодная война есть в каталоге');
  const world = await api('/api/worlds/generate', {
    method: 'POST',
    body: { templateId: coldWar.id, playerCountryCode: 'RUS' },
  });
  const created = await api('/api/games', {
    method: 'POST',
    body: {
      worldId: world.worldId,
      playerName: 'Stability',
      playerRegionId: world.regionIds.RUS,
    },
  });
  const gameId = created.game_id;
  const initial = await gameState(gameId);
  assert.equal(initial.players[0].id, created.player_id, 'playerId совпадает на HTTP-границе');
  console.log('[stability] игра создана, playerId согласован');

  await control({ malformed: true });
  const malformed = await api(`/api/games/${gameId}/time-skip`, {
    method: 'POST', status: 502,
    body: { jump_days: 30, actions: ['Повторяемый приказ'] },
  });
  assert.match(malformed.error, /Ход не выполнен/);
  let state = await gameState(gameId);
  assert.equal(state.currentTurn, initial.currentTurn);
  assert.equal(state.currentDate, initial.currentDate);
  assert.equal(state.history.length, 0);

  const repeated = await api(`/api/games/${gameId}/time-skip`, {
    method: 'POST',
    body: { jump_days: 30, actions: ['Повторяемый приказ'] },
  });
  assert.equal(repeated.type, 'actions_processed');
  assert.equal(repeated.processedCount, 1);
  state = await gameState(gameId);
  assert.equal(state.currentTurn, 2);
  assert.equal(state.history.length, 1);
  const afterFirstTurn = state;
  console.log('[stability] обрыв → 502 без мутаций → успешный повтор');

  const chat = (await api(`/api/games/${gameId}/chats`, {
    method: 'POST', status: 201, body: { participantIds: ['USA'] },
  })).chat;
  await api(`/api/games/${gameId}/chats/${chat.id}/messages`, {
    method: 'POST', body: { content: 'Договорённость до сохранения' },
  });
  const saved = await api(`/api/games/${gameId}/save`, {
    method: 'POST', body: { name: 'stability-save' },
  });
  await api(`/api/games/${gameId}/chats/${chat.id}/messages`, {
    method: 'POST', body: { content: 'СООБЩЕНИЕ_ИЗ_БУДУЩЕГО' },
  });

  await control({ finishReason: 'length' });
  const truncated = await api(`/api/games/${gameId}/time-skip`, {
    method: 'POST', status: 502,
    body: { jump_days: 30, actions: ['Приказ с обрезанным ответом'] },
  });
  assert.match(truncated.error, /length|обрезан/i);
  state = await gameState(gameId);
  assert.equal(state.currentTurn, 2);
  assert.equal(state.history.length, 1);
  console.log('[stability] finish_reason=length отклонён без мутаций');

  await control({ hold: true });
  const activeTurn = api(`/api/games/${gameId}/time-skip`, {
    method: 'POST',
    body: { jump_days: 30, actions: ['LOCK_HOLD'] },
  });
  await waitFor(async () => (await requests()).some(request => request.prompt.includes('LOCK_HOLD')), 'held simulation');
  await api(`/api/games/${gameId}/duplicate`, { method: 'POST', status: 409 });
  await api(`/api/games/${gameId}`, { method: 'DELETE', status: 409 });
  await api(`/api/games/${gameId}/chats/${chat.id}/speak`, { method: 'POST', status: 409 });
  await api(`/api/games/${gameId}/save`, { method: 'POST', status: 409, body: { name: 'busy' } });
  await api(`/api/saves/${saved.save_id}/load`, { method: 'POST', status: 409 });
  await api(`/api/games/${gameId}/rewind`, { method: 'POST', status: 409 });
  assert.equal((await api(`/api/games/${gameId}/rewind`)).canRewind, false);
  await releaseSimulation();
  await activeTurn;
  assert.equal((await gameState(gameId)).currentTurn, 3);
  await api(`/api/games/${gameId}/rewind`, { method: 'POST' });
  state = await gameState(gameId);
  assert.equal(state.currentTurn, 2);
  assert.equal(state.currentDate, afterFirstTurn.currentDate);
  assert.equal(state.history.length, 1);
  console.log('[stability] активный ход: save/load/rewind → 409; затем rewind успешен');

  const sseController = new AbortController();
  const sse = await fetch(`${base}/api/games/${gameId}/events`, { signal: sseController.signal });
  assert.equal(sse.status, 200);
  assert.ok(sse.body);
  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = '';
  const intervene = (async () => {
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) throw new Error('SSE closed before jump_event');
        sseBuffer += decoder.decode(next.value, { stream: true });
        if (/event: jump_event\n/.test(sseBuffer)) {
          await api(`/api/games/${gameId}/intervene`, { method: 'POST', body: {} });
          return;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      sseController.abort();
    }
  })();
  const intervenedTurn = await api(`/api/games/${gameId}/time-skip`, {
    method: 'POST', body: { jump_days: 30, actions: ['Проверка Intervene'] },
  });
  await intervene;
  const partial = intervenedTurn.actions[0].result;
  assert.equal(partial.timelineEvents.length, 1);
  assert.ok(partial.events.some(event => event.includes('Intervene')));
  assert.ok(!partial.narration.includes('Начался новый международный кризис'));
  console.log('[stability] Intervene оставил только применённое событие в нарративе');

  await api(`/api/saves/${saved.save_id}/load`, { method: 'POST' });
  state = await gameState(gameId);
  assert.equal(state.currentTurn, 2);
  assert.equal(state.history.length, 1);
  assert.equal((await api(`/api/games/${gameId}/rewind`)).canRewind, false);
  await api(`/api/games/${gameId}/save`, { method: 'POST', status: 400, body: { name: '__rewind__' } });
  let chats = (await api(`/api/games/${gameId}/chats`)).chats;
  assert.ok(chats.flatMap(item => item.messages).every(message => message.content !== 'СООБЩЕНИЕ_ИЗ_БУДУЩЕГО'));

  await stopBackend();
  await startBackend();
  state = await gameState(gameId);
  assert.equal(state.currentTurn, 2);
  assert.equal(state.currentDate, afterFirstTurn.currentDate);
  assert.equal(state.history.length, 1);
  chats = (await api(`/api/games/${gameId}/chats`)).chats;
  assert.ok(chats.flatMap(item => item.messages).every(message => message.content !== 'СООБЩЕНИЕ_ИЗ_БУДУЩЕГО'));

  const afterRestart = await api(`/api/games/${gameId}/time-skip`, {
    method: 'POST', body: { jump_days: 7, actions: [] },
  });
  assert.equal(afterRestart.type, 'world_simulated');
  assert.equal((await gameState(gameId)).currentTurn, 3);
  await api(`/api/saves/${saved.save_id}/load`, { method: 'POST' });
  assert.equal((await gameState(gameId)).currentTurn, 2);
  console.log('[stability] save/load и история пережили перезапуск; следующий ход успешен');

  const logged = await requests();
  assert.ok(logged.length > 0);
  assert.ok(logged.every(request => request.maxTokens === 12288), 'OpenAI-compatible endpoint получил настроенный maxTokens');
  console.log('[stability] PASSED');
} finally {
  if (backend) await stopBackend().catch(() => {});
  await mock.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(DB + suffix, { force: true });
  }
}
