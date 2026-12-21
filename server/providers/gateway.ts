import crypto from 'node:crypto';
import type { AppStore } from '../store.ts';
import { resolveCredential, type CredentialServiceDeps } from './credentials.ts';
import {
  DEFAULT_OPENAI_MODEL,
  estimateOpenAICostUsd,
  validateFallbackCompatibility
, estimateMaxOpenAICostUsd } from './openaiModels.ts';
import { redactSecrets, safeLog } from './redaction.ts';
import {
  ProviderError,
  type CredentialMode,
  type GenerationMessage,
  type GenerationResponse,
  type ProviderAdapter,
  type ProviderId
} from './types.ts';

export interface CircuitBreakerConfig {
  failureThreshold: number;
  cooldownMs: number;
}

interface CircuitState {
  consecutiveFailures: number;
  openedUntilMs: number;
}

export class ProviderCircuitBreaker {
  private readonly states = new Map<string, CircuitState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;

  constructor(config: Partial<CircuitBreakerConfig> = {}) {
    this.failureThreshold = config.failureThreshold ?? 3;
    this.cooldownMs = config.cooldownMs ?? 30_000;
  }

  private key(provider: string, model: string): string {
    return `${provider}:${model}`;
  }

  isOpen(provider: string, model: string, nowMs = Date.now()): boolean {
    const st = this.states.get(this.key(provider, model));
    if (!st) return false;
    if (st.openedUntilMs > nowMs) return true;
    if (st.openedUntilMs > 0 && st.openedUntilMs <= nowMs) {
      // Half-open reset
      this.states.delete(this.key(provider, model));
    }
    return false;
  }

  recordSuccess(provider: string, model: string): void {
    this.states.delete(this.key(provider, model));
  }

  recordTransientFailure(provider: string, model: string, nowMs = Date.now()): void {
    const k = this.key(provider, model);
    const current = this.states.get(k) ?? { consecutiveFailures: 0, openedUntilMs: 0 };
    current.consecutiveFailures += 1;
    if (current.consecutiveFailures >= this.failureThreshold) {
      current.openedUntilMs = nowMs + this.cooldownMs;
    }
    this.states.set(k, current);
  }

  getSnapshot(provider: string, model: string, nowMs = Date.now()): {
    open: boolean;
    consecutiveFailures: number;
    cooldownRemainingMs: number;
  } {
    const st = this.states.get(this.key(provider, model));
    if (!st) return { open: false, consecutiveFailures: 0, cooldownRemainingMs: 0 };
    const remaining = Math.max(0, st.openedUntilMs - nowMs);
    return {
      open: remaining > 0,
      consecutiveFailures: st.consecutiveFailures,
      cooldownRemainingMs: remaining
    };
  }

  reset(): void {
    this.states.clear();
  }
}

export interface GatewayGenerateInput {
  tenantId: string;
  userId: string;
  projectId: string;
  provider?: ProviderId;
  credentialMode: CredentialMode;
  model: string;
  fallbackEnabled?: boolean;
  fallbackModel?: string;
  prompt?: string;
  systemPrompt?: string;
  messages?: GenerationMessage[];
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  requestId?: string;
  signal?: AbortSignal;
  apiStyle?: 'responses' | 'chat_completions';
  billingEnv: 'sandbox' | 'production';
  /**
   * Explicitly forbids unauthorized funding-source switching.
   * Even if a caller attempts to request switching, BYOK never falls back to PLATFORM_MANAGED.
   */
  allowFundingSourceSwitch?: false;
  budgetScope?: 'user_plan' | 'public_demo';
  demoLimits?: { dailyRequestLimit: number; dailyUsdLimit: number };
  maxRetries?: number;
  maxExecutionMs?: number;
  reservationTtlMs?: number;
}

export interface GatewayGenerateOutput extends GenerationResponse {
  credentialMode: CredentialMode;
  requestedModel: string;
  actualModel: string;
  fallbackUsed: boolean;
  attempts: number;
  circuitBreakerTripped: boolean;
  executedAt: string;
}

export interface GatewayOptions {
  store: AppStore;
  credentialDeps: CredentialServiceDeps;
  adapters: Record<string, ProviderAdapter>;
  circuitBreaker?: ProviderCircuitBreaker;
  maxRetries?: number;
  baseBackoffMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AIProviderGateway {
  private readonly store: AppStore;
  private readonly credentialDeps: CredentialServiceDeps;
  private readonly adapters: Record<string, ProviderAdapter>;
  readonly circuitBreaker: ProviderCircuitBreaker;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: GatewayOptions) {
    this.store = options.store;
    this.credentialDeps = options.credentialDeps;
    this.adapters = options.adapters;
    this.circuitBreaker = options.circuitBreaker ?? new ProviderCircuitBreaker();
    this.maxRetries = Math.min(3, Math.max(0, options.maxRetries ?? 2));
    this.baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 150);
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  private async executeWithRetries(
    adapter: ProviderAdapter,
    apiKey: string,
    model: string,
    input: GatewayGenerateInput,
    requestId: string,
    executionSignal?: AbortSignal,
    maxRetriesOverride?: number,
    deadlineMs?: number
  ): Promise<{ response: GenerationResponse; attempts: number }> {
    let attempts = 0;
    let lastError: ProviderError | null = null;
    const effectiveMaxRetries = Math.min(this.maxRetries, Math.max(0, maxRetriesOverride ?? this.maxRetries));

    for (let attempt = 0; attempt <= effectiveMaxRetries; attempt++) {
      if (executionSignal?.aborted || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
        throw new ProviderError({
          code: 'TIMEOUT',
          message: 'Bounded execution deadline exceeded before upstream completion.',
          httpStatus: 504,
          retryable: true,
          provider: adapter.providerId,
          requestId
        });
      }
      const remainingMs = deadlineMs !== undefined ? Math.max(50, deadlineMs - Date.now()) : undefined;
      const attemptTimeoutMs =
        remainingMs !== undefined && input.timeoutMs !== undefined
          ? Math.min(input.timeoutMs, remainingMs)
          : (remainingMs ?? input.timeoutMs);

      attempts += 1;
      try {
        const response = await adapter.generateText(apiKey, {
          model,
          prompt: input.prompt,
          systemPrompt: input.systemPrompt,
          messages: input.messages,
          maxOutputTokens: input.maxOutputTokens,
          temperature: input.temperature,
          timeoutMs: attemptTimeoutMs,
          requestId,
          signal: executionSignal ?? input.signal,
          apiStyle: input.apiStyle
        });
        this.circuitBreaker.recordSuccess(adapter.providerId, model);
        return { response, attempts };
      } catch (err) {
        const providerErr =
          err instanceof ProviderError
            ? err
            : new ProviderError({
                code: 'PROVIDER_UNAVAILABLE',
                message: 'Unexpected provider error.',
                httpStatus: 502,
                retryable: true,
                provider: adapter.providerId,
                requestId
              });

        lastError = providerErr;

        // Never retry invalid API keys, revoked keys, invalid requests, or incompatible models
        if (!providerErr.retryable) {
          throw providerErr;
        }

        this.circuitBreaker.recordTransientFailure(adapter.providerId, model);

        if (attempt < effectiveMaxRetries) {
          if (executionSignal?.aborted || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
            throw new ProviderError({
              code: 'TIMEOUT',
              message: 'Bounded execution deadline exceeded during retry backoff.',
              httpStatus: 504,
              retryable: true,
              provider: adapter.providerId,
              requestId
            });
          }
          const retryAfterMs = providerErr.retryAfterSeconds
            ? Math.min(2000, providerErr.retryAfterSeconds * 1000)
            : this.baseBackoffMs * Math.pow(2, attempt);
          await this.sleepFn(retryAfterMs);
        }
      }
    }

    throw lastError!;
  }

  async generate(input: GatewayGenerateInput): Promise<GatewayGenerateOutput> {
    const requestId = input.requestId ?? `req_${crypto.randomUUID()}`;
    const provider: ProviderId = input.provider ?? 'openai';
    const adapter = this.adapters[provider];
    if (!adapter) {
      throw new ProviderError({
        code: 'INVALID_REQUEST',
        message: `Unsupported provider "${provider}".`,
        httpStatus: 400,
        retryable: false,
        provider,
        requestId
      });
    }

    const primaryModel = (input.model || DEFAULT_OPENAI_MODEL).trim();
    const primaryMeta = adapter.getModel(primaryModel);
    if (!primaryMeta) {
      throw new ProviderError({
        code: 'MODEL_NOT_FOUND',
        message: `Model "${primaryModel}" is not registered for provider "${provider}".`,
        httpStatus: 400,
        retryable: false,
        provider,
        requestId
      });
    }
    if (!primaryMeta.supportsTextGeneration) {
      throw new ProviderError({
        code: 'MODEL_INCOMPATIBLE',
        message: `Model "${primaryModel}" does not support text generation.`,
        httpStatus: 400,
        retryable: false,
        provider,
        requestId
      });
    }

    // Validate fallback model compatibility upfront if enabled
    const fallbackEnabled = Boolean(input.fallbackEnabled && input.fallbackModel?.trim());
    const fallbackModel = fallbackEnabled ? input.fallbackModel!.trim() : '';
    if (fallbackEnabled) {
      const compat = validateFallbackCompatibility(primaryModel, fallbackModel);
      if (!compat.compatible) {
        throw new ProviderError({
          code: 'MODEL_INCOMPATIBLE',
          message: compat.reason ?? 'Configured fallback model is incompatible.',
          httpStatus: 400,
          retryable: false,
          provider,
          requestId
        });
      }
    }

    // Strict funding-source rule: resolve credential ONLY for the requested credentialMode.
    // Never fall back from CUSTOMER_BYOK to PLATFORM_MANAGED!
    const resolved = await resolveCredential({
      tenantId: input.tenantId,
      projectId: input.projectId,
      provider,
      credentialMode: input.credentialMode,
      deps: this.credentialDeps,
      requestId
    });

    // Separate commercial accounting: reserve platform quota ONLY for PLATFORM_MANAGED.
    // CUSTOMER_BYOK never consumes platform-funded quota!
    // Amendment B: Public demo traffic uses its own atomic global UTC daily budget (never bypassed, fails closed).
    let reservationId: string | undefined;
    let reservedEstimatedCostUsd = 0;
    if (input.credentialMode === 'PLATFORM_MANAGED') {
      if (input.budgetScope === 'public_demo') {
        const dailyRequestLimit = input.demoLimits?.dailyRequestLimit ?? 200;
        const dailyUsdLimit = input.demoLimits?.dailyUsdLimit ?? 1.0;
        const estInputTokens = Math.max(
          400,
          Math.ceil(((input.systemPrompt?.length ?? 0) + (input.prompt?.length ?? 0)) / 3)
        );
        const maxOut = input.maxOutputTokens ?? 320;
        const primaryMaxCost = estimateMaxOpenAICostUsd(primaryModel, estInputTokens, maxOut);
        const fallbackMaxCost = fallbackEnabled ? estimateMaxOpenAICostUsd(fallbackModel, estInputTokens, maxOut) : 0;
        reservedEstimatedCostUsd = Math.max(primaryMaxCost, fallbackMaxCost);

        let reservation;
        // Rule 5: Guarantee reservation TTL strictly exceeds bounded demo execution time + reconciliation buffer
        const boundedDemoExecMs = Math.max(100, input.maxExecutionMs ?? 25_000);
        const demoReservationTtlMs = Math.max(input.reservationTtlMs ?? 90_000, boundedDemoExecMs + 30_000);

        try {
          reservation = await this.store.reserveDemoOpenAIUsage(
            dailyRequestLimit,
            dailyUsdLimit,
            reservedEstimatedCostUsd,
            demoReservationTtlMs
          );
        } catch {
          // Amendment B #7: Fail closed if budget state cannot be verified
          throw new ProviderError({
            code: 'PROVIDER_UNAVAILABLE',
            message: 'Unable to verify global demonstration budget state. Failing closed.',
            httpStatus: 503,
            retryable: true,
            provider,
            requestId
          });
        }

        if (!reservation.ok) {
          await this.recordUsageEvent({
            input,
            model: primaryModel,
            status: 'rejected',
            errorCode: reservation.errorCode ?? 'DEMO_BUDGET_EXCEEDED',
            requestId,
            fallbackUsed: false,
            latencyMs: 0
          });
          throw new ProviderError({
            code: 'DEMO_BUDGET_EXCEEDED',
            message: reservation.message ?? 'Global daily demonstration budget exhausted.',
            httpStatus: reservation.httpStatus ?? 429,
            retryable: false,
            provider,
            requestId
          });
        }
        reservationId = reservation.reservationId;
      } else {
        const estimatedCost = estimateOpenAICostUsd(primaryModel, 400, input.maxOutputTokens ?? 512);
        reservedEstimatedCostUsd = Math.max(0.0005, estimatedCost);
        const reservation = await this.store.reservePlatformOpenAIUsage(
          input.userId,
          input.billingEnv,
          reservedEstimatedCostUsd
        );
        if (!reservation.ok) {
          await this.recordUsageEvent({
            input,
            model: primaryModel,
            status: 'rejected',
            errorCode: reservation.errorCode ?? 'QUOTA_EXCEEDED',
            requestId,
            fallbackUsed: false,
            latencyMs: 0
          });
          throw new ProviderError({
            code: reservation.errorCode === 'CONCURRENCY_LIMIT_REACHED' ? 'RATE_LIMITED' : 'QUOTA_EXCEEDED',
            message: reservation.message ?? 'Platform-funded OpenAI quota exhausted.',
            httpStatus: reservation.httpStatus ?? 402,
            retryable: reservation.errorCode === 'CONCURRENCY_LIMIT_REACHED',
            retryAfterSeconds: reservation.retryAfterSeconds,
            provider,
            requestId
          });
        }
        reservationId = reservation.reservationId;
      }
    }

    const started = Date.now();
    let totalAttempts = 0;
    let circuitTripped = false;
    const effectiveMaxExecutionMs =
      input.budgetScope === 'public_demo'
        ? Math.max(100, input.maxExecutionMs ?? 25_000)
        : input.maxExecutionMs;
    const effectiveMaxRetries =
      input.budgetScope === 'public_demo'
        ? Math.min(this.maxRetries, Math.max(0, input.maxRetries ?? 1))
        : input.maxRetries;
    const deadlineMs = effectiveMaxExecutionMs !== undefined ? started + effectiveMaxExecutionMs : undefined;
    let deadlineController: AbortController | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    if (effectiveMaxExecutionMs !== undefined) {
      deadlineController = new AbortController();
      if (input.signal) {
        if (input.signal.aborted) {
          deadlineController.abort(input.signal.reason);
        } else {
          input.signal.addEventListener('abort', () => deadlineController?.abort(input.signal?.reason), { once: true });
        }
      }
      deadlineTimer = setTimeout(() => {
        deadlineController?.abort(new Error('DEMO_EXECUTION_DEADLINE_EXCEEDED'));
      }, effectiveMaxExecutionMs);
    }
    const executionSignal = deadlineController?.signal ?? input.signal;

    try {
      let result: GenerationResponse | null = null;
      let actualModel = primaryModel;
      let fallbackUsed = false;
      let primaryError: ProviderError | null = null;

      if (this.circuitBreaker.isOpen(provider, primaryModel)) {
        circuitTripped = true;
        primaryError = new ProviderError({
          code: 'CIRCUIT_OPEN',
          message: `Circuit breaker is open for ${provider}/${primaryModel} due to repeated upstream failures.`,
          httpStatus: 503,
          retryable: true,
          provider,
          requestId
        });
      } else {
        try {
          const exec = await this.executeWithRetries(adapter, resolved.apiKey, primaryModel, input, requestId, executionSignal, effectiveMaxRetries, deadlineMs);
          result = exec.response;
          totalAttempts += exec.attempts;
        } catch (err) {
          primaryError =
            err instanceof ProviderError
              ? err
              : new ProviderError({
                  code: 'PROVIDER_UNAVAILABLE',
                  message: 'Primary provider execution failed.',
                  httpStatus: 502,
                  retryable: true,
                  provider,
                  requestId
                });
        }
      }

      // Fallback routing: ONLY on transient/circuit errors AND ONLY with the SAME credential funding source
      if (!result && primaryError) {
        const canFallback =
          fallbackEnabled &&
          (primaryError.retryable || primaryError.code === 'CIRCUIT_OPEN');

        if (!canFallback) {
          throw primaryError;
        }

        if (this.circuitBreaker.isOpen(provider, fallbackModel)) {
          throw new ProviderError({
            code: 'CIRCUIT_OPEN',
            message: `Both primary (${primaryModel}) and fallback (${fallbackModel}) circuits are open.`,
            httpStatus: 503,
            retryable: true,
            provider,
            requestId
          });
        }

        const fallbackExec = await this.executeWithRetries(
          adapter,
          resolved.apiKey, // Same credential funding source!
          fallbackModel,
          input,
          requestId,
          executionSignal,
          effectiveMaxRetries,
          deadlineMs
        );
        result = fallbackExec.response;
        totalAttempts += fallbackExec.attempts;
        actualModel = fallbackModel;
        fallbackUsed = true;
      }

      if (!result) {
        throw new ProviderError({
          code: 'PROVIDER_UNAVAILABLE',
          message: 'No response returned by AI provider.',
          httpStatus: 502,
          retryable: true,
          provider,
          requestId
        });
      }

      if (reservationId) {
        await this.store.commitPlatformOpenAIReservation(reservationId, result.estimatedCostUsd);
      }

      await this.recordUsageEvent({
        input,
        model: actualModel,
        status: 'success',
        errorCode: '',
        requestId,
        fallbackUsed,
        latencyMs: result.latencyMs,
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        totalTokens: result.usage.totalTokens,
        estimatedCostUsd: result.estimatedCostUsd
      });

      safeLog('info', 'ai_gateway.generate.success', {
        requestId,
        tenantId: input.tenantId,
        projectId: input.projectId,
        provider,
        credentialMode: input.credentialMode,
        requestedModel: primaryModel,
        actualModel,
        fallbackUsed,
        totalTokens: result.usage.totalTokens,
        latencyMs: result.latencyMs
      });

      return {
        ...result,
        credentialMode: input.credentialMode,
        requestedModel: primaryModel,
        actualModel,
        fallbackUsed,
        attempts: totalAttempts,
        circuitBreakerTripped: circuitTripped,
        executedAt: new Date().toISOString()
      };
    } catch (err) {
      const providerErr =
        err instanceof ProviderError
          ? err
          : new ProviderError({
              code: 'PROVIDER_UNAVAILABLE',
              message: redactSecrets(err instanceof Error ? err.message : 'Provider execution failed.'),
              httpStatus: 502,
              retryable: false,
              provider,
              requestId
            });

      // Amendment B #5: Handle upstream timeouts conservatively for demo budgets.
      // Do NOT release the reservation when the upstream billing outcome is ambiguous (TIMEOUT).
      if (reservationId) {
        if (input.budgetScope === 'public_demo' && providerErr.code === 'TIMEOUT') {
          await this.store.commitPlatformOpenAIReservation(reservationId, reservedEstimatedCostUsd);
        } else {
          await this.store.releasePlatformOpenAIReservation(reservationId);
        }
      }

      const reqStatus =
        providerErr.code === 'RATE_LIMITED'
          ? 'rate_limited'
          : providerErr.code === 'TIMEOUT'
            ? 'timeout'
            : 'error';

      await this.recordUsageEvent({
        input,
        model: primaryModel,
        status: reqStatus,
        errorCode: providerErr.code,
        requestId,
        fallbackUsed: false,
        latencyMs: Date.now() - started
      });

      safeLog('warn', 'ai_gateway.generate.error', {
        requestId,
        tenantId: input.tenantId,
        projectId: input.projectId,
        provider,
        credentialMode: input.credentialMode,
        model: primaryModel,
        errorCode: providerErr.code,
        httpStatus: providerErr.httpStatus
      });

      throw providerErr;
    } finally {
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  }

  private async recordUsageEvent(params: {
    input: GatewayGenerateInput;
    model: string;
    status: 'success' | 'error' | 'rate_limited' | 'timeout' | 'rejected';
    errorCode: string;
    requestId: string;
    fallbackUsed: boolean;
    latencyMs: number;
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    estimatedCostUsd?: number;
  }): Promise<void> {
    await this.store.insertProviderUsageEvent({
      id: `usage_${crypto.randomUUID()}`,
      tenant_id: params.input.tenantId,
      user_id: params.input.userId,
      project_id: params.input.projectId,
      provider: params.input.provider ?? 'openai',
      credential_mode: params.input.credentialMode,
      model: params.model,
      input_tokens: params.inputTokens ?? 0,
      output_tokens: params.outputTokens ?? 0,
      total_tokens: params.totalTokens ?? 0,
      request_status: params.status,
      error_code: params.errorCode,
      estimated_cost_usd: params.estimatedCostUsd ?? 0,
      latency_ms: Math.max(0, Math.round(params.latencyMs)),
      request_id: params.requestId,
      fallback_used: params.fallbackUsed ? 1 : 0,
      created_at: new Date().toISOString()
    });
  }
}
