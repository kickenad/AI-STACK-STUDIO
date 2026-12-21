import crypto from 'node:crypto';
import type { AppStore } from '../store.ts';
import {
  buildCredentialAad,
  computeKeyFingerprint,
  decryptSecretEnvelope,
  encryptSecretEnvelope,
  extractKeyLast4,
  type KmsProvider
} from './kms.ts';
import {
  ProviderError,
  type ConnectionStatus,
  type CredentialMode,
  type KeyValidationResult,
  type ProviderAdapter,
  type ProviderConnectionRow,
  type ProviderId,
  type SafeProviderConnection
} from './types.ts';

export interface ResolvedCredential {
  provider: ProviderId;
  credentialMode: CredentialMode;
  apiKey: string;
  connectionId?: string;
  keyVersion?: string;
  tenantId: string;
  projectId: string;
}

export interface CredentialServiceDeps {
  store: AppStore;
  kms: KmsProvider;
  openaiAdapter: ProviderAdapter;
  getPlatformOpenAIKey?: () => string | undefined;
}

export function toSafeConnection(row: ProviderConnectionRow): SafeProviderConnection {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    projectId: row.project_id,
    provider: row.provider,
    credentialMode: row.credential_mode,
    maskedKey: row.key_last4 ? `sk-...****${row.key_last4}` : 'not-stored',
    keyLast4: row.key_last4,
    keyFingerprint: row.key_fingerprint,
    encryptionKeyVersion: row.encryption_key_version,
    connectionStatus: row.connection_status,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastValidatedAt: row.last_validated_at,
    revokedAt: row.revoked_at
  };
}

export function validateOpenAIKeyFormat(apiKey: string): { ok: boolean; reason?: string } {
  const trimmed = apiKey.trim();
  if (trimmed.length < 20 || trimmed.length > 256) {
    return { ok: false, reason: 'OpenAI API key length is invalid.' };
  }
  if (!trimmed.startsWith('sk-')) {
    return { ok: false, reason: 'OpenAI API keys must start with "sk-".' };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, reason: 'OpenAI API key must not contain whitespace.' };
  }
  return { ok: true };
}

/**
 * Explicit credential resolution layer.
 * Enforces strict tenant/project ownership and NEVER silently switches from
 * CUSTOMER_BYOK to PLATFORM_MANAGED when a customer credential is missing or invalid.
 */
export async function resolveCredential(params: {
  tenantId: string;
  projectId: string;
  provider: ProviderId;
  credentialMode: CredentialMode;
  deps: CredentialServiceDeps;
  requestId?: string;
}): Promise<ResolvedCredential> {
  const { tenantId, projectId, provider, credentialMode, deps, requestId } = params;

  if (credentialMode === 'PLATFORM_MANAGED') {
    const platformKey = (
      deps.getPlatformOpenAIKey ? deps.getPlatformOpenAIKey() : process.env.OPENAI_API_KEY
    )?.trim();
    if (!platformKey) {
      throw new ProviderError({
        code: 'UNCONFIGURED',
        message: 'Platform-managed OpenAI access is not configured on this server.',
        httpStatus: 503,
        retryable: false,
        provider,
        requestId
      });
    }
    return {
      provider,
      credentialMode: 'PLATFORM_MANAGED',
      apiKey: platformKey,
      tenantId,
      projectId
    };
  }

  // CUSTOMER_BYOK path
  const row = await deps.store.getProviderConnection(tenantId, projectId, provider, 'CUSTOMER_BYOK');
  if (!row) {
    // Check if another tenant owns a connection for this projectId to distinguish cross-tenant vs missing
    const anyForProject = await deps.store.findProviderConnectionByProject(projectId, provider, 'CUSTOMER_BYOK');
    if (anyForProject && anyForProject.tenant_id !== tenantId) {
      throw new ProviderError({
        code: 'UNAUTHORIZED_TENANT',
        message: 'Access denied: project credential belongs to a different tenant.',
        httpStatus: 403,
        retryable: false,
        provider,
        requestId
      });
    }
    throw new ProviderError({
      code: 'CREDENTIAL_NOT_FOUND',
      message: 'No customer OpenAI BYOK credential is connected for this project.',
      httpStatus: 404,
      retryable: false,
      provider,
      requestId
    });
  }

  if (row.tenant_id !== tenantId || row.project_id !== projectId) {
    throw new ProviderError({
      code: 'UNAUTHORIZED_TENANT',
      message: 'Access denied: credential tenant/project binding mismatch.',
      httpStatus: 403,
      retryable: false,
      provider,
      requestId
    });
  }

  if (row.connection_status === 'revoked' || row.connection_status === 'expired' || row.revoked_at) {
    throw new ProviderError({
      code: 'EXPIRED_OR_REVOKED_KEY',
      message: 'The connected OpenAI BYOK credential has been revoked or expired. Rotate or reconnect your key.',
      httpStatus: 401,
      retryable: false,
      provider,
      requestId
    });
  }

  if (row.connection_status === 'invalid') {
    throw new ProviderError({
      code: 'INVALID_API_KEY',
      message: 'The connected OpenAI BYOK credential is marked invalid. Re-validate or rotate your key.',
      httpStatus: 401,
      retryable: false,
      provider,
      requestId
    });
  }

  const aad = buildCredentialAad(tenantId, projectId, provider);
  const plaintext = await decryptSecretEnvelope(row.encrypted_secret, aad, deps.kms);

  return {
    provider,
    credentialMode: 'CUSTOMER_BYOK',
    apiKey: plaintext,
    connectionId: row.id,
    keyVersion: row.encryption_key_version,
    tenantId,
    projectId
  };
}

export async function connectOrRotateCustomerOpenAI(params: {
  tenantId: string;
  userId: string;
  projectId: string;
  apiKey: string;
  deps: CredentialServiceDeps;
  requestId?: string;
}): Promise<{ connection: SafeProviderConnection; validation: KeyValidationResult; rotated: boolean }> {
  const { tenantId, userId, projectId, apiKey, deps, requestId } = params;

  const formatCheck = validateOpenAIKeyFormat(apiKey);
  if (!formatCheck.ok) {
    throw new ProviderError({
      code: 'INVALID_API_KEY',
      message: formatCheck.reason ?? 'Invalid OpenAI API key format.',
      httpStatus: 400,
      retryable: false,
      provider: 'openai',
      requestId
    });
  }

  // Enforce project ownership: reject if another tenant already owns this projectId
  const foreign = await deps.store.findProviderConnectionByProject(projectId, 'openai', 'CUSTOMER_BYOK');
  if (foreign && foreign.tenant_id !== tenantId) {
    throw new ProviderError({
      code: 'UNAUTHORIZED_TENANT',
      message: 'Access denied: project belongs to a different tenant.',
      httpStatus: 403,
      retryable: false,
      provider: 'openai',
      requestId
    });
  }

  const validation = await deps.openaiAdapter.validateKey(apiKey.trim(), { requestId });
  if (!validation.valid) {
    const errCode = validation.errorCode ?? 'INVALID_API_KEY';
    const httpStatus =
      errCode === 'RATE_LIMITED'
        ? 429
        : errCode === 'TIMEOUT'
          ? 504
          : errCode === 'PROVIDER_UNAVAILABLE'
            ? 502
            : errCode === 'PERMISSION_DENIED'
              ? 403
              : 401;
    throw new ProviderError({
      code: errCode,
      message: validation.errorMessage ?? 'OpenAI key validation failed.',
      httpStatus,
      retryable: errCode === 'RATE_LIMITED' || errCode === 'TIMEOUT' || errCode === 'PROVIDER_UNAVAILABLE',
      provider: 'openai',
      requestId
    });
  }

  const aad = buildCredentialAad(tenantId, projectId, 'openai');
  const { encryptedSecret, keyVersion } = await encryptSecretEnvelope(apiKey.trim(), aad, deps.kms);
  const existing = await deps.store.getProviderConnection(tenantId, projectId, 'openai', 'CUSTOMER_BYOK');
  const nowIso = new Date().toISOString();

  const row: ProviderConnectionRow = {
    id: existing?.id ?? `conn_${crypto.randomUUID()}`,
    tenant_id: tenantId,
    user_id: userId,
    project_id: projectId,
    provider: 'openai',
    credential_mode: 'CUSTOMER_BYOK',
    encrypted_secret: encryptedSecret,
    encryption_key_version: keyVersion,
    key_last4: extractKeyLast4(apiKey),
    key_fingerprint: computeKeyFingerprint(apiKey),
    connection_status: 'connected',
    last_error_code: '',
    created_at: existing?.created_at ?? nowIso,
    updated_at: nowIso,
    last_validated_at: validation.checkedAt,
    revoked_at: null
  };

  await deps.store.upsertProviderConnection(row);

  return {
    connection: toSafeConnection(row),
    validation,
    rotated: Boolean(existing)
  };
}

export async function validateStoredOpenAIConnection(params: {
  tenantId: string;
  projectId: string;
  credentialMode: CredentialMode;
  apiKeyOverride?: string;
  deps: CredentialServiceDeps;
  requestId?: string;
}): Promise<{ validation: KeyValidationResult; connection?: SafeProviderConnection }> {
  const { tenantId, projectId, credentialMode, apiKeyOverride, deps, requestId } = params;

  if (apiKeyOverride) {
    const formatCheck = validateOpenAIKeyFormat(apiKeyOverride);
    if (!formatCheck.ok) {
      return {
        validation: {
          valid: false,
          status: 'invalid',
          checkedAt: new Date().toISOString(),
          latencyMs: 0,
          requestId: requestId ?? `req_${crypto.randomUUID()}`,
          errorCode: 'INVALID_API_KEY',
          errorMessage: formatCheck.reason
        }
      };
    }
    const validation = await deps.openaiAdapter.validateKey(apiKeyOverride.trim(), { requestId });
    return { validation };
  }

  // P0-3 + Amendment D: Dedicated validation lookup for CUSTOMER_BYOK that bypasses the 'invalid'
  // status gate ONLY for re-validation, while still enforcing strict tenant/project ownership.
  // Normal generation continues to use resolveCredential(), which refuses invalid and revoked keys.
  let apiKeyToValidate: string;
  let existingRow: ProviderConnectionRow | null = null;

  if (credentialMode === 'CUSTOMER_BYOK') {
    const row = await deps.store.getProviderConnection(tenantId, projectId, 'openai', 'CUSTOMER_BYOK');
    if (!row) {
      const anyForProject = await deps.store.findProviderConnectionByProject(projectId, 'openai', 'CUSTOMER_BYOK');
      if (anyForProject && anyForProject.tenant_id !== tenantId) {
        throw new ProviderError({
          code: 'UNAUTHORIZED_TENANT',
          message: 'Access denied: project credential belongs to a different tenant.',
          httpStatus: 403,
          retryable: false,
          provider: 'openai',
          requestId
        });
      }
      throw new ProviderError({
        code: 'CREDENTIAL_NOT_FOUND',
        message: 'No customer OpenAI BYOK credential is connected for this project.',
        httpStatus: 404,
        retryable: false,
        provider: 'openai',
        requestId
      });
    }
    if (row.tenant_id !== tenantId || row.project_id !== projectId) {
      throw new ProviderError({
        code: 'UNAUTHORIZED_TENANT',
        message: 'Access denied: credential tenant/project binding mismatch.',
        httpStatus: 403,
        retryable: false,
        provider: 'openai',
        requestId
      });
    }
    if (row.connection_status === 'revoked' || row.connection_status === 'expired' || row.revoked_at) {
      throw new ProviderError({
        code: 'EXPIRED_OR_REVOKED_KEY',
        message: 'The connected OpenAI BYOK credential has been revoked or expired. Rotate or reconnect your key.',
        httpStatus: 401,
        retryable: false,
        provider: 'openai',
        requestId
      });
    }
    const aad = buildCredentialAad(tenantId, projectId, 'openai');
    apiKeyToValidate = await decryptSecretEnvelope(row.encrypted_secret, aad, deps.kms);
    existingRow = row;
  } else {
    const resolved = await resolveCredential({
      tenantId,
      projectId,
      provider: 'openai',
      credentialMode,
      deps,
      requestId
    });
    apiKeyToValidate = resolved.apiKey;
  }

  const validation = await deps.openaiAdapter.validateKey(apiKeyToValidate, { requestId });

  if (credentialMode === 'CUSTOMER_BYOK' && existingRow) {
    // P0-3 + Amendment D: On inconclusive results (429, 5xx, timeout, network error, 403 permission restriction),
    // preserve the existing connection_status while recording the error code and timestamp.
    const nextStatus: ConnectionStatus = validation.valid
      ? 'connected'
      : validation.status === 'inconclusive'
        ? existingRow.connection_status
        : validation.status === 'revoked'
          ? 'revoked'
          : 'invalid';
    const nowIso = new Date().toISOString();
    const updated: ProviderConnectionRow = {
      ...existingRow,
      connection_status: nextStatus,
      last_error_code: validation.valid ? '' : (validation.errorCode ?? 'INVALID_API_KEY'),
      last_validated_at: validation.checkedAt,
      updated_at: nowIso,
      revoked_at: nextStatus === 'revoked' ? nowIso : existingRow.revoked_at
    };
    await deps.store.upsertProviderConnection(updated);
    return { validation, connection: toSafeConnection(updated) };
  }

  return { validation };
}

export async function revokeOrDeleteCustomerOpenAI(params: {
  tenantId: string;
  projectId: string;
  hardDelete?: boolean;
  deps: CredentialServiceDeps;
  requestId?: string;
}): Promise<{ deleted: boolean; revoked: boolean }> {
  const { tenantId, projectId, hardDelete = true, deps, requestId } = params;

  const foreign = await deps.store.findProviderConnectionByProject(projectId, 'openai', 'CUSTOMER_BYOK');
  if (foreign && foreign.tenant_id !== tenantId) {
    throw new ProviderError({
      code: 'UNAUTHORIZED_TENANT',
      message: 'Access denied: cannot modify another tenant project connection.',
      httpStatus: 403,
      retryable: false,
      provider: 'openai',
      requestId
    });
  }

  const existing = await deps.store.getProviderConnection(tenantId, projectId, 'openai', 'CUSTOMER_BYOK');
  if (!existing) {
    throw new ProviderError({
      code: 'CREDENTIAL_NOT_FOUND',
      message: 'No OpenAI BYOK connection found for this project.',
      httpStatus: 404,
      retryable: false,
      provider: 'openai',
      requestId
    });
  }

  if (hardDelete) {
    await deps.store.deleteProviderConnection(tenantId, projectId, 'openai', 'CUSTOMER_BYOK');
    return { deleted: true, revoked: true };
  }

  const nowIso = new Date().toISOString();
  await deps.store.upsertProviderConnection({
    ...existing,
    connection_status: 'revoked',
    revoked_at: nowIso,
    updated_at: nowIso
  });
  return { deleted: false, revoked: true };
}
