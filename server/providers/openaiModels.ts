import type { ModelMetadata } from './types.ts';

/**
 * Maintained OpenAI model registry with explicit capability & availability metadata.
 * Do not hardcode assumptions about model availability; update this registry or
 * reconcile against GET /v1/models when validating connections.
 */
export const OPENAI_MODEL_REGISTRY: readonly ModelMetadata[] = [
  {
    id: 'gpt-4.1-mini',
    displayName: 'GPT-4.1 mini',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 0.4,
    outputCostPer1MUsd: 1.6,
    recommendedFor: ['customer_support', 'general_chat', 'cost_efficient_production'],
    compatibleFallbacks: ['gpt-4.1-nano', 'gpt-4o-mini', 'gpt-4.1']
  },
  {
    id: 'gpt-4.1',
    displayName: 'GPT-4.1',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 2.0,
    outputCostPer1MUsd: 8.0,
    recommendedFor: ['complex_reasoning', 'coding', 'enterprise_support'],
    compatibleFallbacks: ['gpt-4.1-mini', 'gpt-4o']
  },
  {
    id: 'gpt-4.1-nano',
    displayName: 'GPT-4.1 nano',
    provider: 'openai',
    family: 'gpt-4.1',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 1_047_576,
    maxOutputTokens: 32_768,
    inputCostPer1MUsd: 0.1,
    outputCostPer1MUsd: 0.4,
    recommendedFor: ['classification', 'low_latency', 'high_volume_triage'],
    compatibleFallbacks: ['gpt-4.1-mini', 'gpt-4o-mini']
  },
  {
    id: 'gpt-4o-mini',
    displayName: 'GPT-4o mini',
    provider: 'openai',
    family: 'gpt-4o',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    inputCostPer1MUsd: 0.15,
    outputCostPer1MUsd: 0.6,
    recommendedFor: ['customer_support', 'fallback', 'lightweight_tasks'],
    compatibleFallbacks: ['gpt-4.1-mini', 'gpt-4.1-nano']
  },
  {
    id: 'gpt-4o',
    displayName: 'GPT-4o',
    provider: 'openai',
    family: 'gpt-4o',
    availability: 'ga',
    supportsTextGeneration: true,
    supportsResponsesApi: true,
    supportsChatCompletions: true,
    supportsStructuredOutputs: true,
    supportsStreaming: true,
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    inputCostPer1MUsd: 2.5,
    outputCostPer1MUsd: 10.0,
    recommendedFor: ['multimodal', 'high_accuracy_support'],
    compatibleFallbacks: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini']
  },
  {
    id: 'o4-mini',
    displayName: 'o4-mini',
    provider: 'openai',
    family: 'o-series',
    availability: 'ga',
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
    compatibleFallbacks: ['gpt-4.1', 'gpt-4.1-mini']
  },
  {
    id: 'text-embedding-3-small',
    displayName: 'text-embedding-3-small (Embeddings Only)',
    provider: 'openai',
    family: 'embeddings',
    availability: 'ga',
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

export const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini';
export const DEFAULT_OPENAI_FALLBACK_MODEL = 'gpt-4o-mini';

export function listOpenAIModels(): ModelMetadata[] {
  return [...OPENAI_MODEL_REGISTRY];
}

export function getOpenAIModel(modelId: string): ModelMetadata | undefined {
  return MODEL_MAP.get(modelId.trim());
}

export function isCompatibleTextModel(modelId: string): boolean {
  const model = getOpenAIModel(modelId);
  return Boolean(model && model.supportsTextGeneration);
}

export function validateFallbackCompatibility(
  primaryModelId: string,
  fallbackModelId: string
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
