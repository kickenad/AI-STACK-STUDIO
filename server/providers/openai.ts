import crypto from 'node:crypto';
import {
  estimateOpenAICostUsd,
  getOpenAIModel,
  listOpenAIModels
} from './openaiModels.ts';
import { redactSecrets } from './redaction.ts';
import {
  ProviderError,
  type GenerationRequest,
  type GenerationResponse,
  type KeyValidationResult,
  type ModelMetadata,
  type ProviderAdapter,
  type ProviderErrorCode
} from './types.ts';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface OpenAIAdapterOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  defaultTimeoutMs?: number;
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const numeric = Number(header.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(300, Math.max(1, Math.ceil(numeric)));
  }
  const parsedDate = Date.parse(header);
  if (!Number.isNaN(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - Date.now()) / 1000);
    return Math.min(300, Math.max(1, diffSec));
  }
  return undefined;
}

function classifyHttpError(
  status: number,
  bodyText: string,
  retryAfterHeader: string | null,
  requestId: string
): ProviderError {
  let upstreamMessage = `OpenAI API returned HTTP ${status}.`;
  let upstreamCode = '';
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; code?: string; type?: string };
    };
    if (parsed?.error?.message) {
      upstreamMessage = redactSecrets(parsed.error.message);
    }
    if (parsed?.error?.code) {
      upstreamCode = String(parsed.error.code).toLowerCase();
    }
  } catch {
    // keep generic message
  }

  const lowerMsg = upstreamMessage.toLowerCase();

  if (status === 401) {
    const isRevokedOrExpired =
      upstreamCode.includes('revoked') ||
      upstreamCode.includes('expired') ||
      lowerMsg.includes('revoked') ||
      lowerMsg.includes('expired') ||
      lowerMsg.includes('deactivated');
    const code: ProviderErrorCode = isRevokedOrExpired ? 'EXPIRED_OR_REVOKED_KEY' : 'INVALID_API_KEY';
    return new ProviderError({
      code,
      message: isRevokedOrExpired
        ? 'The OpenAI API key has expired or been revoked.'
        : 'The OpenAI API key was rejected by OpenAI authentication.',
      httpStatus: 401,
      retryable: false,
      provider: 'openai',
      requestId,
      upstreamStatus: status
    });
  }

  // Amendment D: Do NOT classify every HTTP 403 as an invalid API key.
  // Permission / model-access / org-policy 403s must be classified as PERMISSION_DENIED
  // so they never lock out a valid stored BYOK credential.
  if (status === 403) {
    const isRevokedOrExpired =
      upstreamCode.includes('revoked') ||
      upstreamCode.includes('expired') ||
      lowerMsg.includes('api key has been revoked') ||
      lowerMsg.includes('api key expired') ||
      lowerMsg.includes('key has been deactivated');
    if (isRevokedOrExpired) {
      return new ProviderError({
        code: 'EXPIRED_OR_REVOKED_KEY',
        message: 'The OpenAI API key has expired or been revoked.',
        httpStatus: 401,
        retryable: false,
        provider: 'openai',
        requestId,
        upstreamStatus: status
      });
    }
    const isExplicitInvalidKey =
      upstreamCode === 'invalid_api_key' ||
      lowerMsg.includes('incorrect api key') ||
      lowerMsg.includes('invalid api key');
    if (isExplicitInvalidKey) {
      return new ProviderError({
        code: 'INVALID_API_KEY',
        message: 'The OpenAI API key was rejected by OpenAI authentication.',
        httpStatus: 401,
        retryable: false,
        provider: 'openai',
        requestId,
        upstreamStatus: status
      });
    }
    return new ProviderError({
      code: 'PERMISSION_DENIED',
      message: `OpenAI permission or model-access restriction: ${upstreamMessage}`,
      httpStatus: 403,
      retryable: false,
      provider: 'openai',
      requestId,
      upstreamStatus: status
    });
  }

  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfterHeader) ?? 5;
    return new ProviderError({
      code: 'RATE_LIMITED',
      message: `OpenAI rate limit reached. Retry after ${retryAfterSeconds}s.`,
      httpStatus: 429,
      retryable: true,
      retryAfterSeconds,
      provider: 'openai',
      requestId,
      upstreamStatus: status
    });
  }

  if (status === 404) {
    return new ProviderError({
      code: 'MODEL_NOT_FOUND',
      message: `Requested OpenAI resource or model was not found: ${upstreamMessage}`,
      httpStatus: 404,
      retryable: false,
      provider: 'openai',
      requestId,
      upstreamStatus: status
    });
  }

  if (status === 400 || status === 422) {
    const isModelIncompatible =
      lowerMsg.includes('does not support') ||
      lowerMsg.includes('not a chat model') ||
      lowerMsg.includes('unsupported model');
    return new ProviderError({
      code: isModelIncompatible ? 'MODEL_INCOMPATIBLE' : 'INVALID_REQUEST',
      message: upstreamMessage,
      httpStatus: 400,
      retryable: false,
      provider: 'openai',
      requestId,
      upstreamStatus: status
    });
  }

  return new ProviderError({
    code: 'PROVIDER_UNAVAILABLE',
    message: `OpenAI upstream service error (HTTP ${status}).`,
    httpStatus: status >= 500 ? 502 : status,
    retryable: status >= 500 || status === 408,
    provider: 'openai',
    requestId,
    upstreamStatus: status
  });
}

function linkAbortSignals(timeoutMs: number, external?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  wasTimedOut: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('TIMEOUT'));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(external?.reason ?? new Error('CANCELLED'));
  };

  if (external) {
    if (external.aborted) {
      onExternalAbort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (external) {
        external.removeEventListener('abort', onExternalAbort);
      }
    }
  };
}

function extractResponsesOutputText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === 'string' && payload.output_text.length > 0) {
    return payload.output_text;
  }
  const output = payload.output;
  if (Array.isArray(output)) {
    const parts: string[] = [];
    for (const item of output) {
      if (!item || typeof item !== 'object') continue;
      const content = (item as { content?: unknown }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && typeof block === 'object') {
            const text = (block as { text?: unknown }).text;
            if (typeof text === 'string') parts.push(text);
          }
        }
      }
    }
    if (parts.length > 0) return parts.join('\n').trim();
  }
  return '';
}

export class OpenAIProviderAdapter implements ProviderAdapter {
  readonly providerId = 'openai' as const;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly defaultTimeoutMs: number;

  constructor(options: OpenAIAdapterOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 25_000;
  }

  listModels(): ModelMetadata[] {
    return listOpenAIModels();
  }

  getModel(modelId: string): ModelMetadata | undefined {
    return getOpenAIModel(modelId);
  }

  async validateKey(
    apiKey: string,
    options: { timeoutMs?: number; requestId?: string; signal?: AbortSignal } = {}
  ): Promise<KeyValidationResult> {
    const requestId = options.requestId ?? `req_${crypto.randomUUID()}`;
    const checkedAt = new Date().toISOString();
    const started = Date.now();

    if (!apiKey || !apiKey.trim()) {
      return {
        valid: false,
        status: 'invalid',
        checkedAt,
        latencyMs: 0,
        requestId,
        errorCode: 'INVALID_API_KEY',
        errorMessage: 'API key is required.'
      };
    }

    const timeoutMs = options.timeoutMs ?? Math.min(12_000, this.defaultTimeoutMs);
    const { signal, cleanup, wasTimedOut } = linkAbortSignals(timeoutMs, options.signal);

    try {
      const resp = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'X-Client-Request-Id': requestId
        },
        signal
      });
      const latencyMs = Date.now() - started;
      const bodyText = await resp.text();

      if (!resp.ok) {
        const err = classifyHttpError(resp.status, bodyText, resp.headers.get('retry-after'), requestId);
        // P0-3 + Amendment D: Only confirmed invalid/revoked auth responses change credential validity.
        // 403 permission restrictions, 429 rate limits, 5xx errors, and other non-auth failures are inconclusive.
        const validationStatus =
          err.code === 'EXPIRED_OR_REVOKED_KEY'
            ? 'revoked'
            : err.code === 'INVALID_API_KEY'
              ? 'invalid'
              : 'inconclusive';
        return {
          valid: false,
          status: validationStatus,
          checkedAt,
          latencyMs,
          requestId,
          errorCode: err.code,
          errorMessage: redactSecrets(err.message)
        };
      }

      let modelCount = 0;
      try {
        const parsed = JSON.parse(bodyText) as { data?: unknown[] };
        modelCount = Array.isArray(parsed.data) ? parsed.data.length : 0;
      } catch {
        modelCount = 0;
      }

      return {
        valid: true,
        status: 'connected',
        checkedAt,
        latencyMs,
        requestId,
        availableModelCount: modelCount
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      if (wasTimedOut() || (err instanceof Error && err.name === 'AbortError')) {
        return {
          valid: false,
          status: 'inconclusive',
          checkedAt,
          latencyMs,
          requestId,
          errorCode: 'TIMEOUT',
          errorMessage: `OpenAI key validation timed out after ${timeoutMs}ms.`
        };
      }
      return {
        valid: false,
        status: 'inconclusive',
        checkedAt,
        latencyMs,
        requestId,
        errorCode: 'PROVIDER_UNAVAILABLE',
        errorMessage: 'Unable to reach OpenAI API for key validation.'
      };
    } finally {
      cleanup();
    }
  }

  async listProjectModels(
    apiKey: string,
    options: { timeoutMs?: number; requestId?: string; signal?: AbortSignal } = {}
  ): Promise<Array<{ id: string; shutdown_date?: string | null; deprecated?: boolean }>> {
    const requestId = options.requestId ?? `req_${crypto.randomUUID()}`;
    const timeoutMs = options.timeoutMs ?? Math.min(12_000, this.defaultTimeoutMs);
    const { signal, cleanup, wasTimedOut } = linkAbortSignals(timeoutMs, options.signal);
    try {
      const resp = await this.fetchImpl(`${this.baseUrl}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          'X-Client-Request-Id': requestId
        },
        signal
      });
      const bodyText = await resp.text();
      if (!resp.ok) {
        throw classifyHttpError(resp.status, bodyText, resp.headers.get('retry-after'), requestId);
      }
      const parsed = JSON.parse(bodyText) as {
        data?: Array<{ id?: string; shutdown_date?: string | null; deprecated?: boolean }>;
      };
      if (!Array.isArray(parsed.data)) return [];
      return parsed.data
        .filter((m): m is { id: string; shutdown_date?: string | null; deprecated?: boolean } =>
          Boolean(m && typeof m.id === 'string' && m.id.trim())
        )
        .map((m) => ({
          id: m.id.trim(),
          ...(m.shutdown_date !== undefined ? { shutdown_date: m.shutdown_date } : {}),
          ...(m.deprecated !== undefined ? { deprecated: m.deprecated } : {})
        }));
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (wasTimedOut() || (err instanceof Error && err.name === 'AbortError')) {
        throw new ProviderError({
          code: 'TIMEOUT',
          message: `OpenAI model list request timed out after ${timeoutMs}ms.`,
          httpStatus: 504,
          retryable: true,
          provider: 'openai',
          requestId
        });
      }
      throw new ProviderError({
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Unable to reach OpenAI API to retrieve accessible models.',
        httpStatus: 502,
        retryable: true,
        provider: 'openai',
        requestId
      });
    } finally {
      cleanup();
    }
  }

  async generateText(apiKey: string, request: GenerationRequest): Promise<GenerationResponse> {
    const requestId = request.requestId ?? `req_${crypto.randomUUID()}`;
    const modelMeta = this.getModel(request.model);
    if (!modelMeta) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        message: `Model "${request.model}" is not in the maintained OpenAI model registry.`,
        httpStatus: 400,
        retryable: false,
        provider: 'openai',
        requestId
      });
    }
    if (!modelMeta.supportsTextGeneration) {
      throw new ProviderError({
        code: 'MODEL_INCOMPATIBLE',
        message: `Model "${request.model}" does not support text generation.`,
        httpStatus: 400,
        retryable: false,
        provider: 'openai',
        requestId
      });
    }

    const apiStyle = request.apiStyle ?? (modelMeta.supportsResponsesApi ? 'responses' : 'chat_completions');
    const maxOutputTokens = Math.min(
      Math.max(16, request.maxOutputTokens ?? 512),
      modelMeta.maxOutputTokens
    );
    const timeoutMs = request.timeoutMs ?? this.defaultTimeoutMs;
    const { signal, cleanup, wasTimedOut } = linkAbortSignals(timeoutMs, request.signal);
    const started = Date.now();

    try {
      let endpoint: string;
      let payload: Record<string, unknown>;

      if (apiStyle === 'responses') {
        endpoint = `${this.baseUrl}/responses`;
        const inputMessages = request.messages?.length
          ? request.messages.map((m) => ({ role: m.role, content: m.content }))
          : [
              ...(request.systemPrompt ? [{ role: 'system', content: request.systemPrompt }] : []),
              { role: 'user', content: request.prompt ?? '' }
            ];
        payload = {
          model: modelMeta.id,
          input: inputMessages,
          max_output_tokens: maxOutputTokens,
          ...(typeof request.temperature === 'number' && !modelMeta.family.startsWith('o-')
            ? { temperature: request.temperature }
            : {})
        };
      } else {
        endpoint = `${this.baseUrl}/chat/completions`;
        const messages = request.messages?.length
          ? request.messages
          : [
              ...(request.systemPrompt ? [{ role: 'system', content: request.systemPrompt }] : []),
              { role: 'user', content: request.prompt ?? '' }
            ];
        payload = {
          model: modelMeta.id,
          messages,
          max_completion_tokens: maxOutputTokens,
          ...(typeof request.temperature === 'number' && !modelMeta.family.startsWith('o-')
            ? { temperature: request.temperature }
            : {})
        };
      }

      const resp = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`,
          'X-Client-Request-Id': requestId
        },
        body: JSON.stringify(payload),
        signal
      });

      const latencyMs = Date.now() - started;
      const bodyText = await resp.text();
      if (!resp.ok) {
        throw classifyHttpError(resp.status, bodyText, resp.headers.get('retry-after'), requestId);
      }

      let data: Record<string, unknown>;
      try {
        data = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        throw new ProviderError({
          code: 'PROVIDER_UNAVAILABLE',
          message: 'OpenAI returned malformed JSON response.',
          httpStatus: 502,
          retryable: true,
          provider: 'openai',
          requestId
        });
      }

      let outputText = '';
      let inputTokens = 0;
      let outputTokens = 0;
      let totalTokens = 0;
      let finishReason = 'completed';

      if (apiStyle === 'responses') {
        outputText = extractResponsesOutputText(data);
        const usage = (data.usage ?? {}) as {
          input_tokens?: number;
          output_tokens?: number;
          total_tokens?: number;
        };
        inputTokens = Number(usage.input_tokens ?? 0);
        outputTokens = Number(usage.output_tokens ?? 0);
        totalTokens = Number(usage.total_tokens ?? inputTokens + outputTokens);
        finishReason = String(data.status ?? 'completed');
      } else {
        const choices = Array.isArray(data.choices) ? data.choices : [];
        const first = (choices[0] ?? {}) as {
          message?: { content?: string };
          finish_reason?: string;
        };
        outputText = typeof first.message?.content === 'string' ? first.message.content : '';
        finishReason = String(first.finish_reason ?? 'stop');
        const usage = (data.usage ?? {}) as {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
        inputTokens = Number(usage.prompt_tokens ?? 0);
        outputTokens = Number(usage.completion_tokens ?? 0);
        totalTokens = Number(usage.total_tokens ?? inputTokens + outputTokens);
      }

      return {
        provider: 'openai',
        model: typeof data.model === 'string' && data.model ? data.model : modelMeta.id,
        outputText,
        usage: { inputTokens, outputTokens, totalTokens },
        latencyMs,
        requestId,
        upstreamRequestId: resp.headers.get('x-request-id') ?? undefined,
        finishReason,
        estimatedCostUsd: estimateOpenAICostUsd(modelMeta.id, inputTokens, outputTokens)
      };
    } catch (err) {
      if (err instanceof ProviderError) {
        throw err;
      }
      if (wasTimedOut() || (err instanceof Error && err.name === 'AbortError')) {
        throw new ProviderError({
          code: 'TIMEOUT',
          message: `OpenAI request timed out after ${timeoutMs}ms.`,
          httpStatus: 504,
          retryable: true,
          provider: 'openai',
          requestId
        });
      }
      throw new ProviderError({
        code: 'PROVIDER_UNAVAILABLE',
        message: 'Network error communicating with OpenAI API.',
        httpStatus: 502,
        retryable: true,
        provider: 'openai',
        requestId
      });
    } finally {
      cleanup();
    }
  }
}
