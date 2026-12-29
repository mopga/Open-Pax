/**
 * Open-Pax — LLM Layer: HTTP с таймаутом и ретраями
 * ==================================================
 */

import { LLMError } from './types';

export interface PostJsonOptions {
  timeoutMs: number;
  retries: number;
  providerName: string;
  /** Считать ли ответ стриминговым (SSE) — тогда возвращаем Response как есть */
  stream?: boolean;
}

const RETRYABLE_STATUSES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

function backoffMs(attempt: number): number {
  // 0.7s, 2.1s, 4.5s (экспонента + джиттер)
  return Math.round(700 * Math.pow(2.2, attempt) + Math.random() * 300);
}

/** Строка может пересекать границу сетевых пакетов. Ошибка чтения прерывает весь ответ. */
export async function* responseLines(res: Response, provider: string): AsyncGenerator<string> {
  if (!res.body) throw new LLMError(`${provider}: пустой поток`, { provider, retriable: true });
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) yield line.trim();
    }
    buffer += decoder.decode();
    if (buffer) yield buffer.trim();
  } catch (error) {
    if (error instanceof LLMError) throw error;
    throw new LLMError(`${provider}: обрыв потока ответа`, { provider, retriable: true });
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function parseStreamChunk(line: string, provider: string) {
  let chunk;
  try {
    chunk = JSON.parse(line);
  } catch {
    throw new LLMError(`${provider}: повреждённый JSON в потоке`, { provider, retriable: true });
  }
  if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk) || chunk.error) {
    throw new LLMError(`${provider}: ошибка генерации в потоке`, { provider });
  }
  return chunk;
}

/** Сохраняет общий дедлайн после заголовков и до завершения тела ответа. */
function withResponseTimeout(
  res: Response,
  controller: AbortController,
  timer: NodeJS.Timeout,
  timeoutMs: number,
  providerName: string,
): Response {
  if (!res.body) {
    clearTimeout(timer);
    return res;
  }
  const reader = res.body.getReader();
  let finished = false;
  let onAbort: () => void;
  const finish = () => {
    finished = true;
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', onAbort);
  };
  const body = new ReadableStream<Uint8Array>({
    start(target) {
      onAbort = () => {
        finish();
        target.error(new LLMError(
          `${providerName}: таймаут запроса (${timeoutMs}мс) при чтении ответа.`,
          { provider: providerName, retriable: true },
        ));
        void reader.cancel().catch(() => {});
      };
      controller.signal.addEventListener('abort', onAbort, { once: true });
    },
    async pull(target) {
      try {
        const next = await reader.read();
        if (finished) return;
        if (next.done) {
          finish();
          target.close();
        } else {
          target.enqueue(next.value);
        }
      } catch (error) {
        if (finished) return;
        finish();
        target.error(error);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers,
  });
}

/**
 * POST JSON с AbortController-таймаутом и ретраями с backoff.
 * Бросает LLMError с безопасным сообщением (без тел запросов и ключей).
 */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  opts: PostJsonOptions
): Promise<Response> {
  const { timeoutMs, retries, providerName } = opts;
  let lastError: LLMError | null = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0) {
      const wait = backoffMs(attempt - 1);
      console.warn(`[LLM:${providerName}] retry ${attempt}/${retries} через ${wait}мс…`);
      await new Promise(r => setTimeout(r, wait));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let responseOwnsTimer = false;

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (res.ok) {
        responseOwnsTimer = true;
        return withResponseTimeout(res, controller, timer, timeoutMs, providerName);
      }

      // Ошибка HTTP: вытащим короткое сообщение из тела, если есть
      let detail = '';
      try {
        const errBody: any = await res.json();
        detail = errBody?.error?.message || errBody?.message || '';
        if (typeof detail !== 'string') detail = '';
        detail = detail.substring(0, 200);
      } catch { /* тело не JSON — не страшно */ }

      const retriable = RETRYABLE_STATUSES.has(res.status);
      lastError = new LLMError(
        `${providerName}: HTTP ${res.status}${detail ? ` — ${detail}` : ''}`,
        { provider: providerName, status: res.status, retriable }
      );
      if (!retriable) throw lastError;
    } catch (e: any) {
      if (e instanceof LLMError && !e.retriable) throw e;

      const isTimeout = e?.name === 'AbortError';
      const message = isTimeout
        ? `${providerName}: таймаут запроса (${timeoutMs}мс). Модель слишком медленная или недоступна.`
        : `${providerName}: сетевая ошибка — ${e?.message || e}`;

      if (e instanceof LLMError) {
        lastError = e;
      } else {
        lastError = new LLMError(message, { provider: providerName, retriable: true });
      }
    } finally {
      if (!responseOwnsTimer) clearTimeout(timer);
    }
  }

  throw lastError || new LLMError(`${providerName}: запрос не удался`, { provider: providerName });
}
