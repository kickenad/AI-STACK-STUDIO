import type { ModelLifecycleState, ModelMetadata, ProviderAdapter, ProviderErrorCode } from './types.ts';

/**
 * Date of the last verified refresh against OpenAI's official Models, Pricing, and Deprecations docs
 * (https://developers.openai.com/api/docs/models and https://developers.openai.com/api/docs/deprecations).
 */
export const OPENAI_MODEL_REGISTRY_LAST_REFRESHED = '2026-12-20';

/**
 * Maintained OpenAI model registry with explicit capability, pricing, and lifecycle metadata.
 * Do not hardcode assumptions about model availability; reconcile against GET /v1/models
 * using verifyProjectModelLifecycle() before saving production or demo configurations.
 */
export const OPENAI_MODEL_REGISTRY: readonly ModelMetadata[] = [
  {
    id: 'gpt-6-luna',
    displayName: 'GPT-6 Luna',
    provider: 'openai',
    family: 'gpt-6',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 0.1,
    outputCostPer1MUsd: 0.5,
    recommendedFor: ['customer_support', 'high_volume_triage', 'cost_efficient_production'],
    compatibleFallbacks: ['gpt-6.1-terra', 'gpt-6.2-sol']
  },
  {
    id: 'gpt-6.1-terra',
    displayName: 'GPT-6.1 Terra',
    provider: 'openai',
    family: 'gpt-6',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 1.0,
    outputCostPer1MUsd: 5.0,
    recommendedFor: ['customer_support', 'fallback', 'general_chat'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-6.2-sol']
  },
  {
    id: 'gpt-6.2-sol',
    displayName: 'GPT-6.2 Sol',
    provider: 'openai',
    family: 'gpt-6',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 2.0,
    outputCostPer1MUsd: 10.0,
    recommendedFor: ['coding', 'agents', 'enterprise_support'],
    compatibleFallbacks: ['gpt-6.1-terra', 'gpt-6-luna']
  },
  {
    id: 'gpt-6.3-astra',
    displayName: 'GPT-6.3 Astra',
    provider: 'openai',
    family: 'gpt-6',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    inputCostPer1MUsd: 8.0,
    outputCostPer1MUsd: 40.0,
    recommendedFor: ['complex_reasoning', 'coding'],
    compatibleFallbacks: ['gpt-6.2-sol', 'gpt-6.1-terra']
  },
  {
    id: 'o4-mini',
    displayName: 'o4-mini',
    provider: 'openai',
    family: 'o-series',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 200_000,
    maxOutputTokens: 100_000,
    inputCostPer1MUsd: 1.1,
    outputCostPer1MUsd: 4.4,
    recommendedFor: ['reasoning', 'debugging', 'technical_support'],
    compatibleFallbacks: ['gpt-6.2-sol', 'gpt-6.1-terra']
  },
  {
    id: 'gpt-4.1-mini',
    displayName: 'GPT-4.1 mini (Deprecated — Shutdown 2027-01-14)',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'deprecated',
    lifecycleState: 'deprecated',
    shutdownDate: '2027-01-14',
    recommendedReplacement: 'gpt-6-luna',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 0.4,
    outputCostPer1MUsd: 1.6,
    recommendedFor: ['legacy_migration'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-4o-mini']
  },
  {
    id: 'gpt-4.1',
    displayName: 'GPT-4.1 (Deprecated — Shutdown 2027-01-14)',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'deprecated',
    lifecycleState: 'deprecated',
    shutdownDate: '2027-01-14',
    recommendedReplacement: 'gpt-6-luna',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 2.0,
    outputCostPer1MUsd: 8.0,
    recommendedFor: ['legacy_migration'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-4.1-mini']
  },
  {
    id: 'gpt-4.1-nano',
    displayName: 'GPT-4.1 nano (Shut Down 2026-10-23)',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'deprecated',
    lifecycleState: 'shutdown',
    shutdownDate: '2026-10-23',
    recommendedReplacement: 'gpt-6-luna',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 0.1,
    outputCostPer1MUsd: 0.4,
    recommendedFor: [],
    compatibleFallbacks: []
  },
  {
    id: 'gpt-4o-mini',
    displayName: 'GPT-4o mini (Deprecated — Shutdown 2027-01-14)',
    provider: 'openai',
    family: 'gpt-4o',
    availability: 'deprecated',
    lifecycleState: 'deprecated',
    shutdownDate: '2027-01-14',
    recommendedReplacement: 'gpt-6-luna',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    inputCostPer1MUsd: 0.15,
    outputCostPer1MUsd: 0.6,
    recommendedFor: ['legacy_migration'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-4.1-mini']
  },
  {
    id: 'gpt-4o',
    displayName: 'GPT-4o (Deprecated — Shutdown 2027-01-14)',
    provider: 'openai',
    family: 'gpt-4o',
    availability: 'deprecated',
    lifecycleState: 'deprecated',
    shutdownDate: '2027-01-14',
    recommendedReplacement: 'gpt-6-luna',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    inputCostPer1MUsd: 2.5,
    outputCostPer1MUsd: 10.0,
    recommendedFor: ['legacy_migration'],
    compatibleFallbacks: ['gpt-6-luna', 'gpt-4.1']
  },
  {
    id: 'text-embedding-3-small',
    displayName: 'text-embedding-3-small (Embeddings Only)',
    provider: 'openai',
    family: 'embeddings',
    availability: 'ga',
    lifecycleState: 'active',
    shutdownDate: null,
    recommendedReplacement: null,
    supportsTextGeneration: false,
    supportsResponsesApi: false,
    supportsChatCompletions: false,
    supportsStructuredOutputs: false,
    supportsStreaming: false,
    contextWindow: 8_191,
    maxOutputTokens: 0,
    inputCostPer1MUsd: 0.02,
    outputCostPer1MUsd: 0,
    recommendedFor: ['embeddings'],
    compatibleFallbacks: []
  }
];

const MODEL_MAP = new Map<string, ModelMetadata>(
  OPENAI_MODEL_REGISTRY.map((m) => [m.id, m])
);

export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';
export const DEFAULT_OPENAI_FALLBACK_MODEL = 'gpt-6.1-terra';

export function getDemoModelConfig(env: NodeJS.ProcessEnv = process.env): {
  primaryModel: string;
  fallbackModel: string;
  fallbackEnabled: boolean;
} {
  const primaryModel = (env.OPENAI_DEMO_PRIMARY_MODEL ?? '').trim() || DEFAULT_OPENAI_MODEL;
  const fallbackModel = (env.OPENAI_DEMO_FALLBACK_MODEL ?? '').trim() || DEFAULT_OPENAI_FALLBACK_MODEL;
  const rawFallbackEnabled = (env.OPENAI_DEMO_FALLBACK_ENABLED ?? 'true').trim().toLowerCase();
  const fallbackEnabled = rawFallbackEnabled !== 'false' && rawFallbackEnabled !== '0';
  return { primaryModel, fallbackModel, fallbackEnabled };
}

export function listOpenAIModels(): ModelMetadata[] {
  return [...OPENAI_MODEL_REGISTRY];
}

export function getOpenAIModel(modelId: string): ModelMetadata | undefined {
  return MODEL_MAP.get(modelId.trim());
}

export function isCompatibleTextModel(modelId: string): boolean {
  const model = getOpenAIModel(modelId);
  return Boolean(model && model.supportsTextGeneration && model.lifecycleState !== 'shutdown');
}

export interface AccessibleModelEntry {
  id: string;
  shutdown_date?: string | null;
  deprecated?: boolean;
}

export interface ModelLifecycleVerificationResult {
  ok: boolean;
  modelId: string;
  state: ModelLifecycleState | 'unavailable';
  shutdownDate: string | null;
  recommendedReplacement: string | null;
  errorCode?: ProviderErrorCode;
  reason?: string;
}

function parseUtcDateMs(dateStr: string | null | undefined): number | null {
  if (!dateStr || !dateStr.trim()) return null;
  const trimmed = dateStr.trim();
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Amendment A: Evaluate model lifecycle against registry metadata and optional live GET /v1/models entries.
 * - Rejects unavailable models (not present in accessibleModels when provided).
 * - Rejects models whose shutdown_date has passed.
 * - Rejects deprecated models for new production configs unless allowDeprecatedException is explicitly true.
 * - Verifies endpoint compatibility (responses vs chat_completions) and text-generation support.
 */
export function evaluateModelLifecycle(
  modelId: string,
  options: {
    now?: Date;
    accessibleModels?: AccessibleModelEntry[];
    allowDeprecatedException?: boolean;
    requiredEndpoint?: 'responses' | 'chat_completions';
  } = {}
): ModelLifecycleVerificationResult {
  const trimmed = modelId.trim();
  const now = options.now ?? new Date();
  const nowUtcDayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const registryMeta = getOpenAIModel(trimmed);

  // Check project accessibility if live GET /v1/models data was supplied
  let liveEntry: AccessibleModelEntry | undefined;
  if (options.accessibleModels) {
    liveEntry = options.accessibleModels.find((m) => m.id === trimmed);
    if (!liveEntry) {
      return {
        ok: false,
        modelId: trimmed,
        state: 'unavailable',
        shutdownDate: registryMeta?.shutdownDate ?? null,
        recommendedReplacement: registryMeta?.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
        errorCode: 'MODEL_NOT_FOUND',
        reason: `Model "${trimmed}" is not accessible in the configured OpenAI project.`
      };
    }
  }

  if (!registryMeta && !liveEntry) {
    return {
      ok: false,
      modelId: trimmed,
      state: 'unavailable',
      shutdownDate: null,
      recommendedReplacement: DEFAULT_OPENAI_MODEL,
      errorCode: 'MODEL_NOT_FOUND',
      reason: `Model "${trimmed}" is not in the maintained OpenAI model registry.`
    };
  }

  // Missing deprecation metadata guard: if a model is not in the dated registry and live /v1/models
  // omits deprecation/shutdown metadata, fail conservatively rather than treating it as active.
  if (!registryMeta && liveEntry && liveEntry.shutdown_date === undefined && liveEntry.deprecated === undefined) {
    return {
      ok: false,
      modelId: trimmed,
      state: 'unavailable',
      shutdownDate: null,
      recommendedReplacement: DEFAULT_OPENAI_MODEL,
      errorCode: 'MODEL_INCOMPATIBLE',
      reason: `Model "${trimmed}" is missing verified deprecation and lifecycle metadata (not in dated registry and no lifecycle fields returned by /v1/models).`
    };
  }

  // If both live /v1/models and the dated deprecation table provide a shutdown date, take the earlier (stricter) one.
  const liveShutdownMs = parseUtcDateMs(liveEntry?.shutdown_date);
  const registryShutdownMs = parseUtcDateMs(registryMeta?.shutdownDate);
  let effectiveShutdownDate: string | null = null;
  if (liveShutdownMs !== null && registryShutdownMs !== null) {
    effectiveShutdownDate = liveShutdownMs <= registryShutdownMs
      ? (liveEntry!.shutdown_date ?? null)
      : (registryMeta!.shutdownDate ?? null);
  } else {
    effectiveShutdownDate = liveEntry?.shutdown_date ?? registryMeta?.shutdownDate ?? null;
  }
  const shutdownMs = parseUtcDateMs(effectiveShutdownDate);
  const isShutdownByDate = shutdownMs !== null && shutdownMs <= nowUtcDayMs;
  const isShutdownByRegistry = registryMeta?.lifecycleState === 'shutdown';

  if (isShutdownByDate || isShutdownByRegistry) {
    return {
      ok: false,
      modelId: trimmed,
      state: 'shutdown',
      shutdownDate: effectiveShutdownDate,
      recommendedReplacement: registryMeta?.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
      errorCode: 'MODEL_SHUTDOWN',
      reason: `Model "${trimmed}" was shut down${effectiveShutdownDate ? ` on ${effectiveShutdownDate}` : ''}. Use "${registryMeta?.recommendedReplacement ?? DEFAULT_OPENAI_MODEL}" instead.`
    };
  }

  const isDeprecated =
    Boolean(liveEntry?.deprecated) ||
    Boolean(shutdownMs !== null && shutdownMs > nowUtcDayMs) ||
    registryMeta?.lifecycleState === 'deprecated';

  if (isDeprecated && !options.allowDeprecatedException) {
    return {
      ok: false,
      modelId: trimmed,
      state: 'deprecated',
      shutdownDate: effectiveShutdownDate,
      recommendedReplacement: registryMeta?.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
      errorCode: 'MODEL_DEPRECATED',
      reason: `Model "${trimmed}" is deprecated${effectiveShutdownDate ? ` (scheduled shutdown ${effectiveShutdownDate})` : ''} and cannot be used for new production configurations without an explicit owner-approved temporary exception. Recommended replacement: "${registryMeta?.recommendedReplacement ?? DEFAULT_OPENAI_MODEL}".`
    };
  }

  if (registryMeta) {
    if (!registryMeta.supportsTextGeneration) {
      return {
        ok: false,
        modelId: trimmed,
        state: isDeprecated ? 'deprecated' : 'active',
        shutdownDate: effectiveShutdownDate,
        recommendedReplacement: registryMeta.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
        errorCode: 'MODEL_INCOMPATIBLE',
        reason: `Model "${trimmed}" does not support text generation.`
      };
    }
    const endpoint = options.requiredEndpoint ?? 'responses';
    if (endpoint === 'responses' && !registryMeta.supportsResponsesApi) {
      return {
        ok: false,
        modelId: trimmed,
        state: isDeprecated ? 'deprecated' : 'active',
        shutdownDate: effectiveShutdownDate,
        recommendedReplacement: registryMeta.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
        errorCode: 'MODEL_INCOMPATIBLE',
        reason: `Model "${trimmed}" does not support the OpenAI Responses API.`
      };
    }
    if (endpoint === 'chat_completions' && !registryMeta.supportsChatCompletions) {
      return {
        ok: false,
        modelId: trimmed,
        state: isDeprecated ? 'deprecated' : 'active',
        shutdownDate: effectiveShutdownDate,
        recommendedReplacement: registryMeta.recommendedReplacement ?? DEFAULT_OPENAI_MODEL,
        errorCode: 'MODEL_INCOMPATIBLE',
        reason: `Model "${trimmed}" does not support Chat Completions.`
      };
    }
  }

  return {
    ok: true,
    modelId: trimmed,
    state: isDeprecated ? 'deprecated' : 'active',
    shutdownDate: effectiveShutdownDate,
    recommendedReplacement: registryMeta?.recommendedReplacement ?? null
  };
}

/**
 * Queries OpenAI GET /v1/models for the configured project key and runs evaluateModelLifecycle().
 */
export async function verifyProjectModelLifecycle(
  adapter: ProviderAdapter,
  apiKey: string,
  modelId: string,
  options: {
    now?: Date;
    allowDeprecatedException?: boolean;
    requiredEndpoint?: 'responses' | 'chat_completions';
    timeoutMs?: number;
    requestId?: string;
  } = {}
): Promise<ModelLifecycleVerificationResult> {
  if (!adapter.listProjectModels) {
    return evaluateModelLifecycle(modelId, options);
  }
  const accessibleModels = await adapter.listProjectModels(apiKey, {
    timeoutMs: options.timeoutMs,
    requestId: options.requestId
  });
  return evaluateModelLifecycle(modelId, {
    ...options,
    accessibleModels
  });
}

export function validateFallbackCompatibility(
  primaryModelId: string,
  fallbackModelId: string,
  options: {
    requiredEndpoint?: 'responses' | 'chat_completions';
    allowDeprecatedException?: boolean;
    now?: Date;
  } = {}
): { compatible: boolean; reason?: string } {
  const primary = getOpenAIModel(primaryModelId);
  if (!primary) {
    return { compatible: false, reason: `Unknown primary model "${primaryModelId}".` };
  }
  if (!primary.supportsTextGeneration) {
    return { compatible: false, reason: `Primary model "${primaryModelId}" does not support text generation.` };
  }
  const fallback = getOpenAIModel(fallbackModelId);
  if (!fallback) {
    return { compatible: false, reason: `Unknown fallback model "${fallbackModelId}".` };
  }
  if (!fallback.supportsTextGeneration) {
    return { compatible: false, reason: `Fallback model "${fallbackModelId}" does not support text generation.` };
  }
  if (primary.id === fallback.id) {
    return { compatible: false, reason: 'Fallback model must differ from primary model.' };
  }
  const primaryLifecycle = evaluateModelLifecycle(primary.id, {
    now: options.now,
    allowDeprecatedException: options.allowDeprecatedException ?? true,
    requiredEndpoint: options.requiredEndpoint
  });
  if (!primaryLifecycle.ok) {
    return { compatible: false, reason: primaryLifecycle.reason };
  }
  const fallbackLifecycle = evaluateModelLifecycle(fallback.id, {
    now: options.now,
    allowDeprecatedException: options.allowDeprecatedException ?? true,
    requiredEndpoint: options.requiredEndpoint
  });
  if (!fallbackLifecycle.ok) {
    return { compatible: false, reason: fallbackLifecycle.reason };
  }
  return { compatible: true };
}

export function estimateOpenAICostUsd(
  modelId: string,
  inputTokens: number,
  outputTokens: number
): number {
  const model = getOpenAIModel(modelId);
  if (!model) return 0;
  const inputCost = (Math.max(0, inputTokens) / 1_000_000) * model.inputCostPer1MUsd;
  const outputCost = (Math.max(0, outputTokens) / 1_000_000) * model.outputCostPer1MUsd;
  return Number((inputCost + outputCost).toFixed(8));
}

/**
 * Conservative upper-bound cost estimator used before calling OpenAI for atomic demo budget reservation.
 * Assumes worst-case output token consumption up to maxOutputTokens plus estimated prompt tokens.
 */
export function estimateMaxOpenAICostUsd(
  modelId: string,
  estimatedInputTokens: number,
  maxOutputTokens: number
): number {
  const model = getOpenAIModel(modelId);
  if (!model) {
    // Conservative fallback rate if a custom/unlisted model ID is configured via env
    const fallbackInput = (Math.max(0, estimatedInputTokens) / 1_000_000) * 2.0;
    const fallbackOutput = (Math.max(0, maxOutputTokens) / 1_000_000) * 10.0;
    return Number(Math.max(0.0005, fallbackInput + fallbackOutput).toFixed(8));
  }
  return Number(Math.max(0.0001, estimateOpenAICostUsd(modelId, estimatedInputTokens, maxOutputTokens)).toFixed(8));
}
