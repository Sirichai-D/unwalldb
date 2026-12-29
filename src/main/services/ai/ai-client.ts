// OpenAI-compatible chat client (POST .../chat/completions, GET .../models).
// Runs only in the main process. Errors carry a short reason and the HTTP status,
// never the response body (servers echo parts of the key back) or the key itself.
import type { AiFetchModelsResult, AiProviderKind, AiTestConnectionResult, AiThinking } from '../../../shared/types/ai';

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiChatRequest {
  chatUrl: string;
  apiKey?: string;
  model: string;
  messages: AiChatMessage[];
  timeoutMs: number;
  temperature?: number;
  /** 'off' sends reasoning_effort "none", which Ollama and OpenAI-style servers read as "do not think" */
  thinking?: AiThinking;
  /** Aborted by the user's Stop button */
  signal?: AbortSignal;
}

export interface AiClientOptions {
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}

const MAX_MODELS = 500;
const TEST_PROMPT = 'ตอบคำว่า พร้อม';
const REMOTE_TEST_TIMEOUT_SEC = 60;
const PATH_HINT = 'check the path, for example /v1/chat/completions or /api/chat/completions';

export function modelsUrl(chatUrl: string): string {
  return chatUrl.replace(/\/chat\/completions\/?$/, '/models');
}

export function stripThinkTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

class AiRequestError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
  }
}

function httpReason(status: number): string {
  if (status === 401 || status === 403) return `The API key was rejected (HTTP ${status})`;
  if (status === 404) return `Not found (HTTP 404): ${PATH_HINT}, and the model name`;
  if (status === 429) return 'Too many requests (HTTP 429)';
  return `The AI server returned HTTP ${status}`;
}

export class AiClient {
  private readonly fetchFn: typeof fetch;
  private readonly retryDelayMs: number;

  constructor(options: AiClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? fetch;
    this.retryDelayMs = options.retryDelayMs ?? 1000;
  }

  async fetchModels(request: { chatUrl: string; apiKey?: string; timeoutMs?: number }): Promise<AiFetchModelsResult> {
    try {
      const body = (await this.send(modelsUrl(request.chatUrl), {
        method: 'GET', apiKey: request.apiKey, timeoutMs: request.timeoutMs ?? 15_000,
      })) as { data?: { id?: unknown }[]; models?: { name?: unknown }[] };
      const names = [
        ...(Array.isArray(body?.data) ? body.data.map((m) => m?.id) : []),
        ...(Array.isArray(body?.models) ? body.models.map((m) => m?.name) : []),
      ].filter((n): n is string => typeof n === 'string' && n.length > 0);
      return { ok: true, models: [...new Set(names)].sort().slice(0, MAX_MODELS) };
    } catch (error) {
      return { ok: false, models: [], error: this.reason(error, request.apiKey) };
    }
  }

  async chatCompletion(request: AiChatRequest): Promise<string> {
    try {
      return await this.chatOnce(request);
    } catch (error) {
      if (!(error instanceof AiRequestError) || !error.retryable || request.signal?.aborted) throw this.clean(error, request.apiKey);
      await new Promise((r) => setTimeout(r, this.retryDelayMs));
      try {
        return await this.chatOnce(request);
      } catch (retryError) {
        throw this.clean(retryError, request.apiKey);
      }
    }
  }

  async testConnection(request: {
    chatUrl: string; apiKey?: string; kind: AiProviderKind; model: string; timeoutSec: number; thinking?: AiThinking;
  }): Promise<AiTestConnectionResult> {
    // Ollama on a CPU can take long for the first reply; a remote server should not
    const timeoutSec = request.kind === 'local' ? request.timeoutSec : Math.min(request.timeoutSec, REMOTE_TEST_TIMEOUT_SEC);
    const started = performance.now();
    const seconds = () => Math.round((performance.now() - started) / 100) / 10;
    try {
      await this.chatOnce({
        chatUrl: request.chatUrl, apiKey: request.apiKey, model: request.model,
        messages: [{ role: 'user', content: TEST_PROMPT }], timeoutMs: timeoutSec * 1000, thinking: request.thinking,
      });
      return { ok: true, seconds: seconds() };
    } catch (error) {
      return { ok: false, reason: this.reason(error, request.apiKey), seconds: seconds() };
    }
  }

  private async chatOnce(request: AiChatRequest): Promise<string> {
    const off = request.thinking === 'off';
    let body: { choices?: { message?: { content?: unknown } }[] };
    try {
      body = (await this.send(request.chatUrl, {
        method: 'POST', apiKey: request.apiKey, timeoutMs: request.timeoutMs, signal: request.signal,
        body: {
          model: request.model, messages: request.messages, temperature: request.temperature ?? 0, stream: false,
          ...(off ? { reasoning_effort: 'none' } : {}),
        },
      })) as typeof body;
    } catch (error) {
      // A server that does not know the field may refuse the whole request
      if (off && error instanceof AiRequestError && /HTTP (400|422)\b/.test(error.message)) {
        throw new AiRequestError(`${error.message}. This server may not accept turning thinking off: turn Think back on`, false);
      }
      throw error;
    }
    const content = body?.choices?.[0]?.message?.content;
    const text = typeof content === 'string' ? stripThinkTags(content) : '';
    if (!text) throw new AiRequestError('The AI server sent an empty reply', false);
    return text;
  }

  private async send(url: string, options: {
    method: 'GET' | 'POST'; apiKey?: string; timeoutMs: number; signal?: AbortSignal; body?: unknown;
  }): Promise<unknown> {
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (options.apiKey) headers.authorization = `Bearer ${options.apiKey}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: options.method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        redirect: 'error',
        signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw new AiRequestError('Cancelled', false);
      if (timeout.aborted) throw new AiRequestError(`Timed out after ${Math.round(options.timeoutMs / 1000)} s`, true);
      const cause = String((error as { cause?: { message?: string } })?.cause?.message ?? '');
      if (/redirect/i.test(cause)) throw new AiRequestError('The AI server answered with a redirect, which is not followed', false);
      throw new AiRequestError('Could not reach the AI server', true);
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new AiRequestError(httpReason(response.status), response.status >= 500);
    }
    try {
      return await response.json();
    } catch {
      if (options.signal?.aborted) throw new AiRequestError('Cancelled', false);
      if (timeout.aborted) throw new AiRequestError(`Timed out after ${Math.round(options.timeoutMs / 1000)} s`, true);
      throw new AiRequestError(`The address answered, but not with JSON: ${PATH_HINT}`, false);
    }
  }

  private reason(error: unknown, apiKey?: string): string {
    return this.clean(error, apiKey).message;
  }

  /** Only our own short messages leave this class, with the key cut out as a last guard */
  private clean(error: unknown, apiKey?: string): Error {
    const message = error instanceof AiRequestError ? error.message : 'The AI request failed';
    return new Error(apiKey ? message.split(apiKey).join('***') : message);
  }
}
