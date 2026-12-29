/**
 * Open-Pax — LLM Layer: Ollama (нативный /api/chat)
 * ==================================================
 * Отдельный провайдер, а не OpenAI-совместимый /v1: только нативный API
 * позволяет задать длину контекста (options.num_ctx). По умолчанию Ollama
 * держит маленький контекст и молча обрезает начало промпта — для
 * многотысячного промпта прыжка это означает «модель не видит мир».
 * Заодно нативный ответ даёт точные счётчики токенов (prompt_eval_count/eval_count).
 */

import { parseStreamChunk, postJson, responseLines } from './http';
import { DEFAULT_MAX_TOKENS, LLMError, type LLMGenerateOptions, type LLMProvider, type LLMResponse, type LLMUsage } from './types';

export interface OllamaOptions {
  /** http://localhost:11434 (суффикс /v1 или /api отбрасывается) */
  baseUrl?: string;
  model: string;
  /** Длина контекста в токенах (num_ctx) */
  contextLength?: number;
  timeoutMs?: number;
  retries?: number;
}

export const OLLAMA_DEFAULT_CONTEXT = 32768;

export function normalizeOllamaBaseUrl(baseUrl: string | undefined): string {
  return (baseUrl || 'http://localhost:11434').replace(/\/+$/, '').replace(/\/(v1|api)$/, '');
}

function usageFrom(data: any): LLMUsage | undefined {
  if (typeof data?.prompt_eval_count !== 'number' && typeof data?.eval_count !== 'number') return undefined;
  return { inputTokens: data.prompt_eval_count ?? 0, outputTokens: data.eval_count ?? 0 };
}

export class OllamaProvider implements LLMProvider {
  readonly name = 'ollama';
  readonly model: string;

  private baseUrl: string;
  private contextLength: number;
  private timeoutMs: number;
  private retries: number;

  constructor(opts: OllamaOptions) {
    this.model = opts.model;
    this.baseUrl = normalizeOllamaBaseUrl(opts.baseUrl);
    this.contextLength = opts.contextLength || OLLAMA_DEFAULT_CONTEXT;
    // Локальная модель на большом промпте может думать минутами
    this.timeoutMs = opts.timeoutMs ?? 600_000;
    this.retries = opts.retries ?? 1;
  }

  private buildBody(system: string, user: string, options: LLMGenerateOptions, stream: boolean) {
    return {
      model: this.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user || 'Выполни инструкции из системного сообщения.' },
      ],
      stream,
      ...(options.jsonMode ? { format: 'json' } : {}),
      options: {
        num_ctx: this.contextLength,
        temperature: options.temperature ?? 0.7,
        num_predict: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      },
    };
  }

  async generate(system: string, user: string, options: LLMGenerateOptions = {}): Promise<LLMResponse> {
    const res = await postJson(
      `${this.baseUrl}/api/chat`,
      { 'Content-Type': 'application/json' },
      this.buildBody(system, user, options, false),
      { timeoutMs: this.timeoutMs, retries: this.retries, providerName: this.name }
    );
    let data: any;
    try {
      data = await res.json();
    } catch (error) {
      if (error instanceof LLMError) throw error;
      throw new LLMError(`${this.name}: невалидный JSON в ответе`, { provider: this.name, retriable: true });
    }
    if (data?.done === false || (data?.done_reason !== undefined && data.done_reason !== 'stop')) {
      const suffix = data.done_reason === 'length' ? '; ответ обрезан, увеличьте maxTokens' : '';
      throw new LLMError(`${this.name}: генерация прервана (done_reason: ${String(data.done_reason)})${suffix}`, { provider: this.name });
    }
    const content = data?.message?.content;
    if (typeof content !== 'string' || content.length === 0) {
      throw new LLMError(`${this.name}: пустой ответ модели${data?.error ? ` — ${String(data.error).substring(0, 150)}` : ''}`,
        { provider: this.name, retriable: true });
    }
    const usage = usageFrom(data);
    return { content, usage, tokensUsed: usage ? usage.inputTokens + usage.outputTokens : undefined };
  }

  async stream(
    system: string,
    user: string,
    onToken: (charsSoFar: number, delta?: string) => void,
    options: LLMGenerateOptions = {}
  ): Promise<LLMResponse> {
    const res = await postJson(
      `${this.baseUrl}/api/chat`,
      { 'Content-Type': 'application/json' },
      this.buildBody(system, user, options, true),
      { timeoutMs: this.timeoutMs, retries: this.retries, providerName: this.name, stream: true }
    );
    let content = '';
    let usage: LLMUsage | undefined;
    let doneReason: unknown;
    let done = false;
    for await (const line of responseLines(res, this.name)) {
      if (!line) continue;
      const chunk = parseStreamChunk(line, this.name);
      const delta = chunk.message?.content;
      if (typeof delta === 'string' && delta.length > 0) {
        content += delta;
        onToken(content.length, delta);
      }
      if (chunk.done === true) {
        done = true;
        doneReason = chunk.done_reason;
        usage = usageFrom(chunk);
        break;
      }
    }

    if (!done || (doneReason !== undefined && doneReason !== 'stop')) {
      const suffix = doneReason === 'length' ? '; ответ обрезан, увеличьте maxTokens' : '';
      throw new LLMError(`${this.name}: генерация прервана (done_reason: ${String(doneReason ?? 'нет final-чанка')})${suffix}`, { provider: this.name, retriable: !done });
    }
    if (content.length === 0) {
      throw new LLMError(`${this.name}: пустой стрим от модели`, { provider: this.name, retriable: true });
    }
    return { content, usage, tokensUsed: usage ? usage.inputTokens + usage.outputTokens : undefined };
  }
}
