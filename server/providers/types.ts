export type ProviderId = 'openai';

export type CredentialMode = 'PLATFORM_MANAGED' | 'CUSTOMER_BYOK';

export type ConnectionStatus = 'connected' | 'invalid' | 'revoked' | 'expired' | 'unconfigured';

export type ValidationStatus = ConnectionStatus | 'inconclusive';

export type ModelLifecycleState = 'active' | 'deprecated' | 'shutdown';

export type ProviderErrorCode =
  | 'INVALID_API_KEY'
  | 'EXPIRED_OR_REVOKED_KEY'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'MODEL_INCOMPATIBLE'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'PROVIDER_UNAVAILABLE'
  | 'CIRCUIT_OPEN'
  | 'CREDENTIAL_NOT_FOUND'
  | 'UNAUTHORIZED_TENANT'
  | 'FUNDING_SOURCE_SWITCH_FORBIDDEN'
  | 'QUOTA_EXCEEDED'
  | 'BILLING_MAINTENANCE'
  | 'ENTITLEMENT_DENIED'
  | 'PERMISSION_DENIED'
  | 'MODEL_DEPRECATED'
  | 'MODEL_SHUTDOWN'
  | 'TURNSTILE_FAILED'
  | 'DEMO_DISABLED'
  | 'DEMO_BUDGET_EXCEEDED'
  | 'UNVERIFIED_CLIENT_IP'
  | 'UNCONFIGURED';

export interface ProviderErrorInit {
  code: ProviderErrorCode;
  message: string;
  httpStatus: number;
  retryable?: boolean;
  retryAfterSeconds?: number;
  provider?: string;
  requestId?: string;
  upstreamStatus?: number;
}

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly httpStatus: number;
  readonly retryable: boolean;
  readonly retryAfterSeconds?: number;
  readonly provider?: string;
  readonly requestId?: string;
  readonly upstreamStatus?: number;

  constructor(init: ProviderErrorInit) {
    super(init.message);
    this.name = 'ProviderError';
    this.code = init.code;
    this.httpStatus = init.httpStatus;
    this.retryable = Boolean(init.retryable);
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.provider = init.provider;
    this.requestId = init.requestId;
    this.upstreamStatus = init.upstreamStatus;
  }

  toSafeJSON(redactFn: (s: string) => string): Record<string, unknown> {
    return {
      error: this.code,
      message: redactFn(this.message),
      retryable: this.retryable,
      ...(this.retryAfterSeconds !== undefined ? { retryAfterSeconds: this.retryAfterSeconds } : {}),
      ...(this.provider ? { provider: this.provider } : {}),
      ...(this.requestId ? { requestId: this.requestId } : {})
    };
  }
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface GenerationMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerationRequest {
  model: string;
  prompt?: string;
  systemPrompt?: string;
  messages?: GenerationMessage[];
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  requestId?: string;
  signal?: AbortSignal;
  apiStyle?: 'responses' | 'chat_completions';
}

export interface GenerationResponse {
  provider: string;
  model: string;
  outputText: string;
  usage: TokenUsage;
  latencyMs: number;
  requestId: string;
  upstreamRequestId?: string;
  finishReason: string;
  estimatedCostUsd: number;
}

export interface KeyValidationResult {
  valid: boolean;
  status: ValidationStatus;
  checkedAt: string;
  latencyMs: number;
  requestId: string;
  availableModelCount?: number;
  errorCode?: ProviderErrorCode;
  errorMessage?: string;
}

export interface ModelMetadata {
  id: string;
  displayName: string;
  provider: ProviderId;
  family: string;
  availability: 'ga' | 'preview' | 'deprecated';
  lifecycleState: ModelLifecycleState;
  shutdownDate?: string | null;
  recommendedReplacement?: string | null;
  supportsTextGeneration: boolean;
  supportsResponsesApi: boolean;
  supportsChatCompletions: boolean;
  supportsStructuredOutputs: boolean;
  supportsStreaming: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  inputCostPer1MUsd: number;
  outputCostPer1MUsd: number;
  recommendedFor: string[];
  compatibleFallbacks: string[];
}

export interface ProviderAdapter {
  readonly providerId: ProviderId;
  listModels(): ModelMetadata[];
  getModel(modelId: string): ModelMetadata | undefined;
  validateKey(apiKey: string, options?: { timeoutMs?: number; requestId?: string; signal?: AbortSignal }): Promise<KeyValidationResult>;
  listProjectModels?(apiKey: string, options?: { timeoutMs?: number; requestId?: string; signal?: AbortSignal }): Promise<Array<{ id: string; shutdown_date?: string | null; deprecated?: boolean }>>;
  generateText(apiKey: string, request: GenerationRequest): Promise<GenerationResponse>;
}

export interface ProviderConnectionRow {
  id: string;
  tenant_id: string;
  user_id: string;
  project_id: string;
  provider: string;
  credential_mode: CredentialMode;
  encrypted_secret: string;
  encryption_key_version: string;
  key_last4: string;
  key_fingerprint: string;
  connection_status: ConnectionStatus;
  last_error_code: string;
  created_at: string;
  updated_at: string;
  last_validated_at: string | null;
  revoked_at: string | null;
}

export interface SafeProviderConnection {
  id: string;
  tenantId: string;
  projectId: string;
  provider: string;
  credentialMode: CredentialMode;
  maskedKey: string;
  keyLast4: string;
  keyFingerprint: string;
  encryptionKeyVersion: string;
  connectionStatus: ConnectionStatus;
  lastErrorCode: string;
  createdAt: string;
  updatedAt: string;
  lastValidatedAt: string | null;
  revokedAt: string | null;
}

export interface ProviderUsageEventRow {
  id: string;
  tenant_id: string;
  user_id: string;
  project_id: string;
  provider: string;
  credential_mode: CredentialMode;
  model: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  request_status: 'success' | 'error' | 'rate_limited' | 'timeout' | 'rejected';
  error_code: string;
  estimated_cost_usd: number;
  latency_ms: number;
  request_id: string;
  fallback_used: number;
  created_at: string;
}

export interface ProviderConfigurationRow {
  id: string;
  tenant_id: string;
  user_id: string;
  project_id: string;
  name: string;
  credential_mode: CredentialMode;
  primary_provider: string;
  primary_model: string;
  fallback_provider: string;
  fallback_model: string;
  fallback_enabled: number;
  max_output_tokens: number;
  temperature: number;
  created_at: string;
  updated_at: string;
}
